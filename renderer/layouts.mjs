export const ORDER = ['single', 'cols-2', 'rows-2', 'cols-3', 'rows-3', 'main-left', 'main-top', 'grid-4'];

export const LAYOUTS = {
  single: { label: '1 pane', slots: 1, cols: 1, rows: 1, areas: [[0]] },
  'cols-2': { label: '2 side by side', slots: 2, cols: 2, rows: 1, areas: [[0, 1]] },
  'rows-2': { label: '2 stacked', slots: 2, cols: 1, rows: 2, areas: [[0], [1]] },
  'cols-3': { label: '3 side by side', slots: 3, cols: 3, rows: 1, areas: [[0, 1, 2]] },
  'rows-3': { label: '3 stacked', slots: 3, cols: 1, rows: 3, areas: [[0], [1], [2]] },
  'main-left': { label: '1 left, 2 right', slots: 3, cols: 2, rows: 2, areas: [[0, 1], [0, 2]] },
  'main-top': { label: '1 top, 2 bottom', slots: 3, cols: 2, rows: 2, areas: [[0, 0], [1, 2]] },
  'grid-4': { label: '2 by 2', slots: 4, cols: 2, rows: 2, areas: [[0, 1], [2, 3]] }
};

export const equal = n => Array.from({ length: n }, () => 1 / n);

const GROW = {
  single: { cols: 'cols-2', rows: 'rows-2' },
  'cols-2': { cols: 'cols-3', rows: 'main-left' },
  'rows-2': { cols: 'main-top', rows: 'rows-3' },
  'cols-3': { cols: 'grid-4', rows: 'grid-4' },
  'rows-3': { cols: 'grid-4', rows: 'grid-4' },
  'main-left': { cols: 'grid-4', rows: 'grid-4' },
  'main-top': { cols: 'grid-4', rows: 'grid-4' },
  'grid-4': { cols: null, rows: null }
};

const SHRINK = {
  single: 'single',
  'cols-2': 'single',
  'rows-2': 'single',
  'cols-3': 'cols-2',
  'rows-3': 'rows-2',
  'main-left': 'cols-2',
  'main-top': 'rows-2',
  'grid-4': 'main-left'
};

export function grow(id, prefer = 'cols') {
  return GROW[id]?.[prefer === 'rows' ? 'rows' : 'cols'] ?? null;
}

export function shrink(id) {
  return SHRINK[id] || 'single';
}

export function place({ layout, panes }, id, prefer = 'cols') {
  if (panes.includes(id)) return { layout, panes };
  const empty = panes.indexOf(null);
  if (empty !== -1) {
    return { layout, panes: panes.map((p, i) => (i === empty ? id : p)) };
  }
  const next = grow(layout, prefer);
  if (!next) throw new Error('Up to 4 panes fit. Close a pane first.');
  const slots = LAYOUTS[next].slots;
  const filled = [...panes, id];
  while (filled.length < slots) filled.push(null);
  return { layout: next, panes: filled };
}

export function removeSlot({ layout, panes }, index) {
  if (layout === 'single') return { layout: 'single', panes: [null] };
  const next = shrink(layout);
  const remaining = panes.filter((_, i) => i !== index);
  const slots = LAYOUTS[next].slots;
  const nextPanes = remaining.slice(0, slots);
  while (nextPanes.length < slots) nextPanes.push(null);
  return { layout: next, panes: nextPanes };
}

export function choose({ panes, threadId }, next) {
  const slots = LAYOUTS[next].slots;
  const filled = panes.filter(Boolean);
  let kept;
  if (filled.length <= slots) {
    kept = [...filled];
    while (kept.length < slots) kept.push(null);
  } else if (filled.includes(threadId)) {
    const keep = new Set([threadId]);
    for (const id of filled) {
      if (keep.size >= slots) break;
      keep.add(id);
    }
    kept = filled.filter(id => keep.has(id));
  } else {
    kept = filled.slice(0, slots);
  }
  return { layout: next, panes: kept };
}

export function gridStyle(id, cols, rows) {
  const spec = LAYOUTS[id];
  return {
    gridTemplateColumns: cols.map(f => `minmax(0, ${f}fr)`).join(' '),
    gridTemplateRows: rows.map(f => `minmax(0, ${f}fr)`).join(' '),
    gridTemplateAreas: spec.areas.map(row => `"${row.map(s => `s${s}`).join(' ')}"`).join(' ')
  };
}

export function dividers(id) {
  const { cols, rows, areas } = LAYOUTS[id];
  const out = [];
  for (let c = 0; c < cols - 1; c++) {
    let from = null;
    for (let r = 0; r <= rows; r++) {
      const split = r < rows && areas[r][c] !== areas[r][c + 1];
      if (split && from === null) from = r;
      if (!split && from !== null) {
        out.push({ axis: 'col', index: c, from, to: r });
        from = null;
      }
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    let from = null;
    for (let c = 0; c <= cols; c++) {
      const split = c < cols && areas[r][c] !== areas[r + 1][c];
      if (split && from === null) from = c;
      if (!split && from !== null) {
        out.push({ axis: 'row', index: r, from, to: c });
        from = null;
      }
    }
  }
  return out;
}

const sum = (list, from, to) => {
  let total = 0;
  for (let i = from; i < to; i++) total += list[i];
  return total;
};

export function dividerStyle(divider, cols, rows) {
  if (divider.axis === 'col') {
    return {
      left: `calc(${sum(cols, 0, divider.index + 1) * 100}% - 3px)`,
      width: '7px',
      top: `${sum(rows, 0, divider.from) * 100}%`,
      height: `${sum(rows, divider.from, divider.to) * 100}%`
    };
  }
  return {
    top: `calc(${sum(rows, 0, divider.index + 1) * 100}% - 3px)`,
    height: '7px',
    left: `${sum(cols, 0, divider.from) * 100}%`,
    width: `${sum(cols, divider.from, divider.to) * 100}%`
  };
}

export function resize(fractions, index, delta, min) {
  const pair = fractions[index] + fractions[index + 1];
  const low = Math.min(min, pair / 2);
  const first = Math.min(pair - low, Math.max(low, fractions[index] + delta));
  return fractions.map((f, i) => (i === index ? first : i === index + 1 ? pair - first : f));
}
