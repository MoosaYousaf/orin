import { useLayoutEffect } from 'react';

// Chromium's top layer escapes the pane clip while preserving DOM ancestry for
// outside presses, keyboard events, and focus in the originating composer.
export function useTopLayer(ref, open, commands = false) {
  useLayoutEffect(() => {
    if (!open) return;
    const popup = commands ? ref.current : ref.current.querySelector('.picker-pop');
    const anchor = commands ? popup.parentElement.querySelector('.composer') : ref.current;
    if (!anchor) return;
    popup.showPopover();
    const position = () => {
      const r = anchor.getBoundingClientRect();
      const above = r.top - 14, below = innerHeight - r.bottom - 14;
      // The composer's command menu always prefers the space above it. A picker opens below when its list fits there.
      const up = (commands || popup.scrollHeight > below) && (above >= below || popup.scrollHeight <= above);
      const height = Math.max(80, Math.min(commands ? 340 : 520, up ? above : below));
      popup.style.maxHeight = height + 'px';
      if (commands) popup.style.width = r.width + 'px';
      else popup.style.setProperty('--anchor', r.width + 'px');
      const x = popup.classList.contains('end') ? r.right - popup.offsetWidth : r.left;
      popup.style.left = Math.max(8, Math.min(x, innerWidth - popup.offsetWidth - 8)) + 'px';
      popup.style.top = Math.max(8, Math.min(up ? r.top - 6 - popup.offsetHeight : r.bottom + 6,
        innerHeight - popup.offsetHeight - 8)) + 'px';
    };
    position();
    // A list of options starts at the chosen one. The composer keeps the focus while its command menu is open.
    if (!commands) {
      const start = ['input', '[aria-selected="true"]', 'button'].map(s => popup.querySelector(s)).find(Boolean);
      start?.focus({ preventScroll: true });
      start?.scrollIntoView({ block: 'nearest' });
    }
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(popup);
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
      if (popup.matches(':popover-open')) popup.hidePopover();
    };
  }, [ref, open, commands]);
}
