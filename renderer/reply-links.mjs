export function destination(raw) {
  if (!raw || raw.length > 8192 || /[\x00-\x1f\\]/.test(raw)) throw Error('Unsupported link.');
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw);
    if (url.username || url.password) throw Error('Unsupported web link.');
    return { web: url.href };
  }
  const decoded = decodeURIComponent(raw);
  if (decoded.startsWith('#')) return { fragment: decoded.slice(1) };
  const match = /^([^:#?\\\x00-\x1f]+?)(?:(?::|#L)([1-9]\d{0,8}))?$/.exec(decoded);
  if (!match || decoded.startsWith('//') || match[1].split('/').includes('..') ||
      !/[^\s/]\.[\w-]+$/.test(match[1])) throw Error('Expected a web link or a file in this workspace.');
  return { path: match[1], line: Number(match[2]) || null };
}

// Work on the Markdown tree so fenced examples and existing links stay intact.
export function linkReferences() {
  function visit(node) {
    if (!node.children || ['link', 'linkReference', 'definition'].includes(node.type)) return;
    node.children = node.children.flatMap(child => {
      if (!['inlineCode', 'text'].includes(child.type)) { visit(child); return [child]; }
      const pieces = [];
      let end = 0;
      for (const m of child.value.matchAll(/(?:^|(?<=[\s("'“]))(?:\/|\.\/)?(?:[\w.-]+\/)*[\w.-]+\.[\w-]+(?::|#L)[1-9]\d{0,8}(?=$|[\s),;.!?"'”\]])/g)) {
        if (child.type === 'inlineCode' && m[0] !== child.value) continue;
        try { destination(m[0]); } catch { continue; }
        if (m.index > end) pieces.push({ type: 'text', value: child.value.slice(end, m.index) });
        pieces.push({ type: 'link', url: m[0], children: [{ type: child.type, value: m[0] }] });
        end = m.index + m[0].length;
      }
      if (!end) return [child];
      if (end < child.value.length) pieces.push({ type: 'text', value: child.value.slice(end) });
      return pieces;
    });
  }
  return visit;
}

export function appendSuggestion(text, addition) {
  if (!addition?.trim() || addition.length > 2200) throw Error('Invalid draft suggestion.');
  const result = text ? text + '\n\n' + addition : addition;
  if (result.length > 200000) throw Error('There is not enough space in this draft.');
  return result;
}
