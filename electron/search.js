// Sidebar text search returns the first matching message in each conversation and enough context to identify it.
function searchThreads(threads, query) {
  const needle = String(query || '').trim().toLowerCase().slice(0, 200);
  if (!needle) return [];
  const hits = [];
  for (const thread of threads) {
    let hit = null;
    for (const message of thread.messages || []) {
      for (const part of message.parts || []) {
        if (part.type !== 'text' && part.type !== 'thinking') continue;
        const text = String(part.text || '').replace(/\s+/g, ' ').trim();
        const at = text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const start = Math.max(0, at - 45), end = Math.min(text.length, at + needle.length + 55);
        hit = { id: thread.id, messageId: message.id,
          snippet: `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}` };
        break;
      }
      if (hit) break;
    }
    if (hit) hits.push(hit);
    if (hits.length >= 500) break;
  }
  return hits;
}

module.exports = { searchThreads };
