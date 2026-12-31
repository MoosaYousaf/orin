// Count direct list items only. Decimal markers are widest at one end of the sequence.
export function orderedListMarkerWidth(node) {
  const count = node?.children.filter(child => child.tagName === 'li').length ?? 0;
  if (count === 0) return 1;
  const { start, reversed } = node.properties ?? {};
  const first = Number.isInteger(start) ? start : reversed ? count : 1;
  const last = first + (reversed ? 1 - count : count - 1);
  return Math.max(String(first).length, String(last).length);
}
