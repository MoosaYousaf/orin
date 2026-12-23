import { useCallback, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useDismiss, useOpenOn } from './ModelPicker.jsx';
import { useTopLayer } from './useTopLayer.js';
import { listKeys, typeKeys } from '../focus.js';

// The one select of the app. A native select element opens the system menu, which ignores the theme (test/rules.test.js
// forbids it). The list opens in the top layer but stays inside its opener in the DOM, so it also works in a <dialog>.
// options: [id, label] pairs or { id, label, detail, danger, disabled }. onPick gets the id with its own type.
// placeholder: the text while no option matches the value; without one, the first option shows.
// chip: the borderless look of the row under the message box.
export function Select({ options, value, onPick, label, placeholder, chip, disabled, title, danger, align = 'start', openKey }) {
  const [open, setOpen] = useState(false);
  useOpenOn(disabled ? null : openKey, useCallback(() => setOpen(true), []));
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  useTopLayer(ref, open);
  const items = options.map(o => (Array.isArray(o) ? { id: o[0], label: o[1] } : o));
  const current = items.find(o => o.id === value);
  const text = current?.label ?? placeholder ?? items[0]?.label;
  const openKeys = e => {
    if (open || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation(); setOpen(true);
  };
  // A key that acts here must not also close the window below or move in the list around it.
  const keys = e => {
    if (e.key === 'Tab') { close(); return; }
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (!listKeys(e, e.currentTarget) && !typeKeys(e, e.currentTarget)) return;
    e.stopPropagation();
  };
  return (
    <div className={`picker ${chip ? '' : 'select'}`} ref={ref}>
      <button type="button" className={chip ? `chip ${danger ? 'danger' : ''}` : `select-btn ${current ? '' : 'empty'}`} disabled={disabled} title={title} data-picker={label}
        aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${text}`} onClick={() => setOpen(!open)} onKeyDown={openKeys}>
        <span className="chip-label">{text}</span> <ChevronDown size={13} />
      </button>
      {open ? (
        // preventDefault: a press between the options must not reach the <label> around the field, which would press the button.
        <div popover="manual" className={`popover picker-pop option-pop ${align} ${items.some(o => o.detail) ? 'wide' : ''}`} role="listbox" aria-label={label} onKeyDown={keys} onClick={e => e.preventDefault()}>
          <div className="pick-scroll">
            {items.map(o => (
              <button type="button" key={o.id} role="option" aria-selected={o.id === value} disabled={o.disabled} className={`pick-item option-item ${o.id === value ? 'selected' : ''} ${o.danger ? 'danger' : ''}`} onClick={() => { close(); if (o.id !== value) onPick(o.id); }}>
                <span className="option-text"><span className="pick-label">{o.label}</span>{o.detail ? <span className="option-detail">{o.detail}</span> : null}</span>
                {o.id === value ? <Check size={14} className="pick-check" /> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
