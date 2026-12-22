import { useState } from 'react';
import { LAYOUTS, ORDER, dividers } from '../layouts.mjs';
import { Menu } from './Menu.jsx';

const edges = count => (count === 2 ? [1.5, 8.5, 14.5] : count === 3 ? [1.5, 5.5, 10.5, 14.5] : [1.5, 14.5]);
const rowEdges = count => (count === 2 ? [2.5, 8.5, 13.5] : count === 3 ? [2.5, 6.5, 9.5, 13.5] : [2.5, 13.5]);

export function LayoutIcon({ id }) {
  const spec = LAYOUTS[id] || LAYOUTS.single;
  const xs = edges(spec.cols);
  const ys = rowEdges(spec.rows);
  const lines = dividers(LAYOUTS[id] ? id : 'single');
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.33" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      {lines.map(d => (d.axis === 'col'
        ? <line key={`c-${d.index}-${d.from}`} x1={xs[d.index + 1]} x2={xs[d.index + 1]} y1={ys[d.from]} y2={ys[d.to]} />
        : <line key={`r-${d.index}-${d.from}`} y1={ys[d.index + 1]} y2={ys[d.index + 1]} x1={xs[d.from]} x2={xs[d.to]} />
      ))}
    </svg>
  );
}

export function LayoutPicker({ value = 'single', onChange, label = 'Pane layout' }) {
  const [menu, setMenu] = useState(null);
  const close = () => setMenu(null);
  return <>
    <button className="icon-btn" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!menu}
      onClick={e => setMenu(menu ? null : { anchor: e.currentTarget.getBoundingClientRect(), trigger: e.currentTarget })}>
      <LayoutIcon id={value} />
    </button>
    {menu ? (
      <Menu anchor={menu.anchor} trigger={menu.trigger} onClose={close} label={label}>
        <div className="layout-grid" role="none">
          {ORDER.map(id => (
            <button key={id} role="menuitemradio" className={`icon-btn layout-option ${value === id ? 'on' : ''}`}
              aria-label={LAYOUTS[id].label} title={LAYOUTS[id].label} aria-checked={value === id}
              onClick={() => { close(); onChange(id); }}>
              <LayoutIcon id={id} />
            </button>
          ))}
        </div>
      </Menu>
    ) : null}
  </>;
}
