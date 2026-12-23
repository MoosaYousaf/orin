import { createScanner, history, parseBlocks, eligible } from '../electron/artifacts.mjs';

const indexes = new WeakMap();
export function artifactIndex(messages) {
  if (!indexes.has(messages)) indexes.set(messages, history(messages));
  return indexes.get(messages);
}

const parsed = new WeakMap();
export function blocksFor(part) {
  if (!parsed.has(part)) parsed.set(part, parseBlocks(part.text));
  return parsed.get(part);
}

export function selection(ui, threadId, block, live = false, automatic = false) {
  const back = ui.panel === 'artifacts' ? ui.artifact?.back : ui.panel;
  return { ...ui, panel: 'artifacts', artifact: { threadId, block, live, back, automatic, code: false } };
}

// Only presentation state lives here. Draft continues to own the actual reply.
// A stream remembers dismissed blocks across rerenders and pane switches.
export function artifactStream(threadId) {
  const readers = new Map(), seen = new Set();
  return (ui, parts, saved = null) => {
    const active = ui.threadId === threadId && !ui.skillsPage && !ui.agentsPage && !ui.focus;
    const current = ui.artifact?.threadId === threadId && ui.artifact.live ? ui.artifact : null;
    // Follow new artifacts only while the panel is still following this reply.
    // A manual selection, another tool or a pinned Code view takes precedence.
    const follow = (!ui.panel && !ui.artifactDrafts?.[threadId]) || (ui.panel === 'artifacts' && ui.artifact?.automatic && !ui.artifact.code);
    let next = null, selected = null;
    parts.forEach((part, i) => {
      if (part.type !== 'text' || !part.text) return;
      if (!readers.has(i)) readers.set(i, createScanner());
      const blocks = readers.get(i)(part.text);
      parsed.set(part, blocks);
      for (const block of blocks) {
        if (block.kind !== 'artifact' || (saved && (!eligible(saved) || !block.complete))) continue;
        const key = [i, block.start, block.slug].join('/');
        const entry = { ...block, part: i, messageId: saved?.id };
        if (!seen.has(key) && active && follow && !ui.settings) next = entry;
        seen.add(key);
        if (current && current.block.part === i && current.block.start === block.start && current.block.slug === block.slug) selected = entry;
      }
    });
    if (next) return selection(ui, threadId, next, !saved, true);
    if (!current || ui.panel !== 'artifacts') return ui;
    if (!selected) return { ...ui, panel: current.back, artifact: null };
    return { ...ui, artifact: { ...current, block: selected, live: !saved } };
  };
}

export function selectedEntry(messages, view) {
  if (!view?.block || view.live || !messages) return null;
  const block = view.block;
  return artifactIndex(messages).versions.get(block.slug)?.find(v =>
    v.messageId === block.messageId && (block.key ? v.key === block.key && v.at === block.at &&
      v.ref === block.ref && v.version === block.version :
      v.part === block.part && v.start === block.start)) || null;
}

export function panelSize(width, sidebar, columns, preferred = 460) {
  const available = width - (sidebar ? width <= 1000 ? 220 : 252 : 0);
  const max = available - Math.max(400, columns * 340);
  return { drawer: max < 340, width: Math.max(340, Math.min(max, preferred)), max };
}
