// Pointer reordering, ported from TradingViewRep app/public/sortable.js (its floating-toolbar sortable): a press becomes a drag after 5 px;
// the item follows the pointer on one axis inside the list, keeps its hover look and stays above its neighbours; a
// neighbour slides one item over once the dragged item's centre passes its centre. Additions to TradingView: the
// crossing test uses the layout from drag start (so moving back is symmetric) and works for items of different widths
// (chart tabs), neighbours slide in 150 ms, the item settles into its slot before the drop is applied, Escape cancels,
// and a scrolling list scrolls near its edges.
const DISTANCE = 5;
const SLIDE = 'transform 150ms cubic-bezier(.2, 0, 0, 1)';
const EDGE = 28;

/**
 * @param {HTMLElement} container element that receives the pointer events
 * @param {object} o
 * @param {(pressed?: HTMLElement) => HTMLElement[]} o.items visible sortable items in order; at drag start it gets
 *   the pressed item and may return only the items that item can move among
 * @param {'x'|'y'|(() => 'x'|'y')} o.axis
 * @param {(from: number, to: number, el: HTMLElement) => void} o.onDrop called when the order changed
 * @param {(event: PointerEvent, el: HTMLElement) => boolean} [o.filter] return false to leave the press alone
 * @param {() => void} [o.onPress] called when a press on an item begins (the list should not re-render until onEnd)
 * @param {() => void} [o.onStart] called when the press becomes a drag
 * @param {(dragged: boolean) => void} [o.onEnd] called when the press ends: after a drop, a cancel or a plain click
 * @param {HTMLElement} [o.scroller] scrolling ancestor of the items
 */
export function makeSortable(container, o) {
  let press = null, drag = null;
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const axisOf = () => (typeof o.axis === 'function' ? o.axis() : o.axis);
  const scrollPos = (ax) => (o.scroller ? (ax === 'x' ? o.scroller.scrollLeft : o.scroller.scrollTop) : 0);

  function onDown(e) {
    if (e.button !== 0 || !e.isPrimary || press || drag) return;
    const list = o.items();
    const el = list.find((item) => item.contains(e.target));
    if (!el || (o.filter && !o.filter(e, el))) return;
    press = { x: e.clientX, y: e.clientY, id: e.pointerId, el };
    o.onPress?.();
    addEventListener('pointermove', onMove, true);
    addEventListener('pointerup', onUp, true);
    addEventListener('pointercancel', onCancel, true);
    addEventListener('keydown', onKey, true);
  }

  function start() {
    const list = o.items(press.el), index = list.indexOf(press.el), ax = axisOf();
    if (index < 0 || list.length < 2) return false;
    // The pressed look scales the item (:active). Measure it at its layout size, or the first and last slots are out of reach.
    Object.assign(press.el.style, { transition: 'none', transform: 'none' });
    const rects = list.map((item) => item.getBoundingClientRect());
    const lo = (r) => (ax === 'x' ? r.left : r.top), hi = (r) => (ax === 'x' ? r.right : r.bottom);
    const s0 = scrollPos(ax);
    // content coordinates: client position plus the list's scroll offset at drag start
    const span = rects.map((r) => ({ lo: lo(r) + s0, hi: hi(r) + s0, c: (lo(r) + hi(r)) / 2 + s0 }));
    const gap = list.length > 1 ? Math.max(0, span[1].lo - span[0].hi) : 0;
    const me = span[index];
    drag = { list, index, ax, span, s0, size: me.hi - me.lo + gap, min: span[0].lo - me.lo, max: span[span.length - 1].hi - me.hi,
      moved: new Array(list.length).fill(0), d: 0, raf: 0, edge: 0 };
    const el = press.el;
    el.classList.add('sorting');
    container.classList.add('sorting-active');
    Object.assign(el.style, { position: el.style.position || 'relative', zIndex: '10', transition: 'none' });
    for (const item of list) if (item !== el) item.style.transition = reduced() ? 'none' : SLIDE;
    o.onStart?.();
    return true;
  }

  function update(clientX, clientY) {
    const { ax, span, index, list } = drag;
    const delta = (ax === 'x' ? clientX - press.x : clientY - press.y) + scrollPos(ax) - drag.s0;
    drag.d = Math.max(drag.min, Math.min(drag.max, delta));
    press.el.style.transform = ax === 'x' ? `translateX(${drag.d}px)` : `translateY(${drag.d}px)`;
    // TradingView: a neighbour moves once the dragged centre passes the neighbour's centre. For equal sizes that is
    // the same as reaching the neighbour's slot, which is the test here, so a wide item can also pass a narrow one.
    const me = span[index], d = drag.d;
    list.forEach((item, i) => {
      if (i === index) return;
      const shift = i < index ? (d <= span[i].lo - me.lo ? 1 : 0) : (d >= span[i].hi - me.hi ? -1 : 0);
      if (shift === drag.moved[i]) return;
      drag.moved[i] = shift;
      item.style.transform = shift ? (ax === 'x' ? `translateX(${shift * drag.size}px)` : `translateY(${shift * drag.size}px)`) : '';
    });
  }

  // Scroll a scrolling list while the pointer is near its leading or trailing edge.
  function autoScroll(clientX, clientY) {
    if (!o.scroller) return;
    const r = o.scroller.getBoundingClientRect(), ax = drag.ax;
    const p = ax === 'x' ? clientX : clientY, a = ax === 'x' ? r.left : r.top, b = ax === 'x' ? r.right : r.bottom;
    drag.edge = p < a + EDGE ? -Math.ceil((a + EDGE - p) / 3) : p > b - EDGE ? Math.ceil((p - b + EDGE) / 3) : 0;
    if (!drag.edge || drag.raf) return;
    const tick = () => {
      if (!drag || !drag.edge) { if (drag) drag.raf = 0; return; }
      if (ax === 'x') o.scroller.scrollLeft += drag.edge; else o.scroller.scrollTop += drag.edge;
      update(drag.lastX, drag.lastY);
      drag.raf = requestAnimationFrame(tick);
    };
    drag.raf = requestAnimationFrame(tick);
  }

  function onMove(e) {
    if (!press || e.pointerId !== press.id || drag?.settling) return;
    if (!drag) {
      if (Math.max(Math.abs(e.clientX - press.x), Math.abs(e.clientY - press.y)) < DISTANCE) return;
      if (!start()) return end();
    }
    if (!press.el.isConnected) return finish(false);   // the list re-rendered under the drag
    e.preventDefault();
    drag.lastX = e.clientX; drag.lastY = e.clientY;
    update(e.clientX, e.clientY);
    autoScroll(e.clientX, e.clientY);
  }

  function onUp(e) { if (press && e.pointerId === press.id && !drag?.settling) finish(true); }
  function onCancel(e) { if (press && e.pointerId === press.id && !drag?.settling) finish(false); }
  function onKey(e) { if (e.key === 'Escape' && drag && !drag.settling) { e.preventDefault(); e.stopPropagation(); finish(false); } }

  function finish(commit) {
    if (!drag) return end();
    // A drag is never a click on the item it started on.
    const swallow = (c) => { c.preventDefault(); c.stopImmediatePropagation(); };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, true), 0);
    cancelAnimationFrame(drag.raf);
    const { index, moved, span, list, ax } = drag, el = press.el;
    let to = index;
    if (commit && el.isConnected) to = index - moved.filter((m, i) => i < index && m).length + moved.filter((m, i) => i > index && m).length;
    if (!commit) list.forEach((item) => { if (item !== el) item.style.transform = ''; });
    const target = to > index ? span[to].hi - span[index].hi : to < index ? span[to].lo - span[index].lo : 0;
    const settle = target - (scrollPos(ax) - drag.s0);
    const done = () => {
      for (const item of list) Object.assign(item.style, { transition: 'none', transform: '', zIndex: '' });
      el.classList.remove('sorting');
      container.classList.remove('sorting-active');
      void container.offsetWidth;
      for (const item of list) item.style.transition = '';
      if (to !== index) o.onDrop(index, to, el);
      end();
    };
    drag = { ...drag, settling: true };
    if (reduced() || Math.abs(settle - drag.d) < 0.5 || !el.isConnected) return done();
    el.style.transition = SLIDE;
    el.style.transform = ax === 'x' ? `translateX(${settle}px)` : `translateY(${settle}px)`;
    let called = false;
    const once = () => { if (!called) { called = true; done(); } };
    el.addEventListener('transitionend', once, { once: true });
    setTimeout(once, 200);
  }

  function end() {
    const pressed = Boolean(press), dragged = Boolean(drag);
    removeEventListener('pointermove', onMove, true);
    removeEventListener('pointerup', onUp, true);
    removeEventListener('pointercancel', onCancel, true);
    removeEventListener('keydown', onKey, true);
    press = null; drag = null;
    if (pressed) o.onEnd?.(dragged);
  }

  container.addEventListener('pointerdown', onDown);
  return {
    get active() { return Boolean(drag); },
    destroy() { container.removeEventListener('pointerdown', onDown); if (drag) finish(false); else end(); },
  };
}
