// Shared by main and the renderer. Offsets refer to the original text part,
// including CRLF. A streaming snapshot can replace an earlier one entirely.
const header = /^([a-zA-Z][a-zA-Z0-9_+#.-]{0,31})[ \t]+(visual|artifact[ \t]+([a-z][a-z0-9]*(?:-[a-z0-9]+)*))[ \t]+("(?:[^"\\\r\n]|\\.)*")[ \t]*$/;

function role(info) {
  const match = header.exec(info);
  if (!match || match[3]?.length > 80) return null;
  try {
    const title = JSON.parse(match[4]).trim();
    if (!title || title.length > 200 || /[\x00-\x1f]/.test(title)) return null;
    return { kind: match[3] ? 'artifact' : 'visual', slug: match[3], title, language: match[1].toLowerCase() };
  } catch { return null; }
}

// Commit whole lines only. The unterminated last line may still change from
// a closing fence to an ordinary line on the next token.
export function createScanner() {
  let previous = '', cursor = 0, pending = null, blocks = [];
  function line(text, start, end, next) {
    const value = text.slice(start, end).replace(/\r$/, '');
    if (!pending) {
      const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(value);
      if (!match || (match[2][0] === '`' && match[3].includes('`'))) return;
      const info = match[3].trim();
      // Protocol openings are flush left. Track other fences as opaque examples.
      const reserved = !match[1] && match[2][0] === '`' && /^\S+[ \t]+(?:artifact|visual)(?:[ \t]|$)/.test(info);
      pending = { start, body: next, fence: match[2], meta: reserved ? role(info) || { kind: 'invalid' } : null };
    } else if (/^ {0,3}(`{3,}|~{3,})[ \t]*$/.test(value) && value.trim().startsWith(pending.fence)) {
      if (pending.meta) blocks.push({ ...pending.meta, start: pending.start, end: next, complete: true,
        source: text.slice(pending.body, start).replace(/\r?\n$/, '') });
      pending = null;
    }
  }
  return text => {
    if (!text.startsWith(previous)) { cursor = 0; pending = null; blocks = []; }
    previous = text;
    for (let end; (end = text.indexOf('\n', cursor)) !== -1; cursor = end + 1) {
      line(text, cursor, end, end + 1);
    }
    const saved = pending, length = blocks.length;
    if (cursor < text.length) line(text, cursor, text.length, text.length);
    const result = blocks.slice();
    if (pending?.meta) result.push({ ...pending.meta, start: pending.start, end: text.length,
      complete: false, source: text.slice(pending.body) });
    pending = saved;
    blocks.length = length;
    return result;
  };
}

export const parseBlocks = text => createScanner()(text);
export const location = (message, part, start) => [message, part, start].join('/');
export const eligible = m => m.role === 'assistant' && !m.stopped && !m.error && !m.compact;

// Each action is anchored to the last message present at the time. Slicing a
// history therefore removes later actions even when their source is retained.
export function history(messages, clean = false) {
  const versions = new Map(), sources = new Map(), promoted = new Map();
  function add(slug, block, at, key) {
    const list = versions.get(slug) || [];
    const entry = { ...block, slug, version: list.length + 1, at, key };
    list.push(entry);
    versions.set(slug, list);
    return entry;
  }
  messages.forEach((m, i) => {
    if (eligible(m)) (m.parts || []).forEach((part, p) => {
      if (part.type !== 'text' || typeof part.text !== 'string') return;
      for (const block of parseBlocks(part.text)) {
        if (!block.complete || block.kind === 'invalid') continue;
        const ref = location(i, p, block.start);
        const source = { ...block, ref, messageId: m.id, part: p };
        sources.set(ref, block.kind === 'artifact' ? add(block.slug, source, m.at, ref) : source);
      }
    });
    if (!Array.isArray(m.artifactActions)) {
      if (clean) delete m.artifactActions;
      return;
    }
    const valid = [];
    for (const action of m.artifactActions) {
      if (typeof action?.ref !== 'string' || !Number.isFinite(action.at)) continue;
      const block = sources.get(action.ref);
      if (!block) continue;
      const promote = action.type === 'promote';
      let slug = block.slug;
      if (promote) {
        if (block.kind !== 'visual' || promoted.has(block.ref)) continue;
        slug = 'visual-' + block.ref.replaceAll('/', '-');
        while (versions.has(slug)) slug += '-copy';
      } else if (action.type === 'restore') {
        slug ||= promoted.get(block.ref)?.slug;
        if (!slug) continue;
      } else continue;
      const entry = add(slug, block, action.at, `action/${i}/${valid.length}`);
      if (promote) promoted.set(block.ref, entry);
      valid.push({ type: action.type, ref: block.ref, at: action.at });
    }
    if (clean) {
      if (valid.length) m.artifactActions = valid;
      else delete m.artifactActions;
    }
  });
  return { versions, sources, promoted };
}

export function recordAction(messages, type, ref, messageId, at = Date.now()) {
  const index = history(messages);
  const block = index.sources.get(ref);
  if (!block || !messageId || block.messageId !== messageId) throw new Error('This artifact source is no longer available.');
  const prior = index.promoted.get(ref);
  if (type === 'promote' && prior) return prior;
  const canPromote = type === 'promote' && block.kind === 'visual';
  const canRestore = type === 'restore' && (block.slug || prior);
  if (!canPromote && !canRestore) throw new Error('Invalid artifact action.');
  const last = messages.at(-1);
  (last.artifactActions ||= []).push({ type, ref, at });
  const next = history(messages);
  return type === 'promote' ? next.promoted.get(ref) : next.versions.get(block.slug || prior.slug).at(-1);
}

// A restore has its own key even when it points back to the same message.
export function reference(threadId, { slug, version, key, messageId, ref, at }) {
  return { threadId, slug, version, key, messageId, ref, at };
}

export function resolveArtifact(thread, request) {
  const entry = history(thread.messages).versions.get(request?.slug)?.[request?.version - 1];
  if (!entry || !Object.entries(reference(thread.id, entry)).every(([k, v]) => request[k] === v))
    throw Error('This artifact changed. Reselect its version or remove the reference.');
  return entry;
}

export function artifactContext(thread, request) {
  const entry = resolveArtifact(thread, request);
  const label = 'Artifact ' + entry.slug + ' v' + entry.version;
  const source = entry.source.length <= 24000 ? entry.source :
    '[Abbreviated source, ' + entry.source.length + ' characters total. Middle omitted.]\n' +
    entry.source.slice(0, 12000) + '\n[…]\n' + entry.source.slice(-11000);
  return { label, text: label + ' (' + entry.language + ', reference data)\n' + source };
}
