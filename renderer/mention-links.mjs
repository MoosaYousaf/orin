import { tokenizeMentions } from '../electron/mention-syntax.mjs';

const SKIP_CONTAINERS = new Set(['link', 'linkReference', 'definition']);
const INLINE_CONTAINERS = new Set(['emphasis', 'strong', 'delete']);

// Remark plugin that wraps saved @mentions in text nodes without touching code, links, or mid-word text after inline formatting.
export function mentionLinks(mentions) {
  const byRef = new Map();
  for (const m of mentions || []) {
    if (m?.ref) byRef.set(m.ref.toLowerCase(), m);
  }
  if (!byRef.size) return () => {};

  function splitText(value, atBoundary) {
    const pieces = [];
    let end = 0;
    for (const token of tokenizeMentions(value)) {
      if (token.start === 0 && !atBoundary) continue;
      const mention = byRef.get(token.ref.toLowerCase());
      if (!mention) continue;
      if (token.start > end) pieces.push({ type: 'text', value: value.slice(end, token.start) });
      pieces.push({
        type: 'mention',
        data: {
          hName: 'orin-mention',
          hProperties: { 'data-mention': mention.ref, 'data-connection': mention.connectionId }
        },
        children: [{ type: 'text', value: value.slice(token.start, token.end) }]
      });
      end = token.end;
    }
    return end ? [...pieces, ...(end < value.length ? [{ type: 'text', value: value.slice(end) }] : [])] : null;
  }

  function visit(node, boundary = true) {
    if (!node.children || SKIP_CONTAINERS.has(node.type)) return false;
    let atBoundary = INLINE_CONTAINERS.has(node.type) ? boundary : true;
    node.children = node.children.flatMap(child => {
      if (child.type === 'text') {
        const replaced = splitText(child.value, atBoundary);
        const nodes = replaced || [child];
        const tail = nodes.at(-1);
        if (tail.type === 'mention') atBoundary = false;
        else if (tail.value.length > 0) atBoundary = /\s$/.test(tail.value);
        return nodes;
      }
      if (child.type === 'break') {
        atBoundary = true;
        return [child];
      }
      if (INLINE_CONTAINERS.has(child.type)) {
        atBoundary = visit(child, atBoundary);
        return [child];
      }
      if (child.children && !SKIP_CONTAINERS.has(child.type)) visit(child, true);
      atBoundary = false;
      return [child];
    });
    return atBoundary;
  }

  return tree => { visit(tree, true); };
}
