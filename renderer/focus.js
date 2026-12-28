import { useLayoutEffect, useRef } from 'react';

// Keyboard focus for the whole window: modals keep it inside, popups give it back, and arrow keys move in lists.
const CONTROLS = 'a[href], button, input, textarea, iframe, summary, [tabindex]';
export const focusable = root => [...root.querySelectorAll(CONTROLS)].filter(el =>
  !el.disabled && el.tabIndex >= 0 && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }));

const nowhere = () => !document.activeElement || document.activeElement === document.body;

// The control that opens something now. A menu closes when its item opens a dialog, so the menu's own opener counts.
const opener = () => {
  const el = document.activeElement;
  return el?.closest('.menu, .rewind-menu')?.opener || el;
};
// A row shows its options button only on hover or while it has focus, so the row's first button takes focus first.
function giveBack(el) {
  if (!el?.isConnected) return;
  el.focus();
  if (document.activeElement !== el) {
    el.closest('.thread-row')?.querySelector('button')?.focus();
    el.focus();
  }
}

// Remembers what had focus when a popup or modal opens (in the first render, before autofocus) and focuses it again
// after the close, unless something else took the focus.
export function useReturnFocus(open, to) {
  const back = useRef(null);
  if (open && !back.current) back.current = to || opener();
  useLayoutEffect(() => {
    if (!open) return;
    return () => {
      const el = back.current;
      back.current = null;
      queueMicrotask(() => { if (nowhere()) giveBack(el); });
    };
  }, [open]);
  return back;
}

// Runs a command, then focuses what `target` returns, unless the user moved the focus while the command ran.
export async function focusAfter(run, target) {
  const from = opener();
  try { return await run(); }
  finally {
    // A menu or dialog that closes with the command gives its focus back first.
    setTimeout(() => { if (nowhere() || document.activeElement === from) target()?.focus(); });
  }
}

const modals = [];
export const modalOpen = () => modals.length > 0 || !!document.querySelector('dialog:modal');

// A modal box: focus starts in it, Tab stays in it, Escape closes it also when nothing has focus, and focus goes back
// to the opener. Only the newest modal acts. Native <dialog> elements and menus on top of it keep their own keys.
export function useModal(ref, close, { first, back } = {}) {
  useReturnFocus(true, back);
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    const root = ref.current;
    modals.push(root);
    const top = () => modals.at(-1) === root && !document.querySelector('dialog:modal');
    const enter = last => {
      const list = focusable(root);
      ((last ? list.at(-1) : list[0]) || root).focus();
    };
    if (!root.contains(document.activeElement)) {
      const start = first && root.querySelector(first);
      if (start) start.focus(); else enter();
    }
    // Capture: this runs before React closes a modal, so one Escape never closes two.
    const key = e => {
      if (!top()) return;
      if (e.key === 'Escape' && nowhere()) { e.preventDefault(); e.stopPropagation(); latest.current(); return; }
      if (e.key !== 'Tab') return;
      const at = document.activeElement;
      if (at?.closest('.menu, .find-bar')) return;
      const list = focusable(root);
      if (!root.contains(at) || at === root || !list.length || at === (e.shiftKey ? list[0] : list.at(-1))) { e.preventDefault(); enter(e.shiftKey); }
    };
    // Focus can also leave through a frame, which gets its own keys.
    const moved = e => {
      if (top() && !root.contains(e.target) && !e.target.closest?.('.menu, .find-bar')) enter();
    };
    document.addEventListener('keydown', key, true);
    document.addEventListener('focusin', moved);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('focusin', moved);
      modals.splice(modals.indexOf(root), 1);
    };
  }, []);
}

// Arrow keys, Home, and End move through the controls of a list. A text field in the list keeps Home, End, and its
// own left and right arrows. Returns true when the key moved the focus.
export function listKeys(e, root, { selector = 'button', grid = false } = {}) {
  if (e.altKey || e.metaKey || e.ctrlKey || e.nativeEvent?.isComposing) return false;
  const typing = e.target.matches('textarea, input:not([type="checkbox"])');
  const step = { ArrowDown: 1, ArrowUp: -1, ...(grid && !typing ? { ArrowRight: 1, ArrowLeft: -1 } : {}) }[e.key];
  const edge = !typing && { Home: 0, End: -1 }[e.key];
  if (!step && !Number.isInteger(edge)) return false;
  const items = focusable(root).filter(el => el.matches(selector));
  if (!items.length) return false;
  const at = items.indexOf(document.activeElement);
  e.preventDefault();
  items.at(step ? (at < 0 ? (step > 0 ? 0 : -1) : (at + step) % items.length) : edge).focus();
  return true;
}

// A typed letter moves to the next option that starts with it. Returns true when the key was a letter or a digit.
export function typeKeys(e, root) {
  if (e.altKey || e.metaKey || e.ctrlKey || e.key.length !== 1 || e.key === ' ') return false;
  const items = focusable(root), at = items.indexOf(document.activeElement) + 1;
  [...items.slice(at), ...items.slice(0, at)].find(el => el.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
  return true;
}

// Control+Tab: the sidebar, the main view, and the side panel in turn. It is the way out of the terminal, where Tab
// belongs to the shell.
const AREAS = [
  ['.sidebar', '.thread-title[aria-current]'],
  ['.main', '.xterm-helper-textarea, .pane.active .composer textarea, .composer textarea'],
  ['.panel', '.panel-body button']
];
export function moveArea(step) {
  if (modalOpen()) return;
  const areas = AREAS.map(([root, start]) => [document.querySelector(root), start])
    .filter(([el]) => el && !el.closest('[inert]') && focusable(el).length);
  if (!areas.length) return;
  const at = areas.findIndex(([el]) => el.contains(document.activeElement));
  const [root, start] = areas.at(at < 0 ? (step > 0 ? 0 : -1) : (at + step) % areas.length);
  const preferred = [...root.querySelectorAll(start)].find(el => !el.disabled && el.checkVisibility({ visibilityProperty: true }));
  (preferred || focusable(root)[0]).focus();
}
