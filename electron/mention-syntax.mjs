// Shared pure syntax for @mentions of agents and models in electron/named.js and the composer.
const TOKEN = /(?:^|\s)@((?:[^\s\\]|\\ )+)/g;
const TRAILING = /[.,;:!?)]+$/;

// Returns every @token in text with start (index of '@'), end (after ref, before stripped punctuation),
// rawEnd (after the matched token), and ref.
export function tokenizeMentions(text) {
  const value = String(text ?? '');
  const tokens = [];
  for (const match of value.matchAll(TOKEN)) {
    const raw = match[1];
    const ref = raw.replace(TRAILING, '');
    if (!ref) continue;
    const start = match.index + match[0].indexOf('@');
    tokens.push({ start, end: start + 1 + ref.length, rawEnd: start + 1 + raw.length, ref });
  }
  return tokens;
}

// Complete recognized mentions for inline chips: known target ref followed by whitespace, stripped trailing
// punctuation, or the end of text when the caret is not inside the token.
export function completeMentions(text, targets, { caret = null } = {}) {
  const value = String(text ?? '');
  if (!value || !targets?.length) return [];
  const byRef = new Map(targets.map(t => [t.ref.toLowerCase(), t]));
  const chips = [];
  for (const token of tokenizeMentions(value)) {
    const target = byRef.get(token.ref.toLowerCase());
    if (!target) continue;
    const complete = token.end < token.rawEnd
      || (token.rawEnd < value.length && /\s/.test(value[token.rawEnd]))
      || (token.rawEnd === value.length && (caret == null || caret <= token.start || caret > token.end));
    if (complete) chips.push({ ...token, target });
  }
  return chips;
}
