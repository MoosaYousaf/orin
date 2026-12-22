const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const YAML = require('yaml');
const { createTwoFilesPatch } = require('diff');
const { problems } = require('./skills');
const { walk } = require('./skill-library');

function toolList(value) {
  if (value == null) return [];
  if (Array.isArray(value) && value.every(v => typeof v === 'string')) return [...new Set(value)];
  if (typeof value !== 'string') throw new Error('allowed-tools must be a string or list of tools.');
  const entries = [];
  let depth = 0, token = '';
  for (const c of value + ',') {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (!depth && /[\s,]/.test(c)) { if (token) entries.push(token); token = ''; }
    else token += c;
    if (depth < 0) break;
  }
  if (depth) throw new Error('Unbalanced parentheses in allowed-tools.');
  return [...new Set(entries)];
}

function inspect(folder) {
  const files = walk(folder).map(({ rel, size, full }) => ({ rel, size, executable: !!(fs.statSync(full).mode & 0o111) }));
  const data = fs.readFileSync(path.join(folder, 'SKILL.md'));
  if (!isUtf8(data) || data.includes(0)) throw new Error('SKILL.md must be UTF-8 text.');
  const raw = data.toString().replace(/^\uFEFF/, '');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) throw new Error('SKILL.md needs YAML frontmatter between two --- lines.');
  const doc = YAML.parseDocument(match[1], { schema: 'core', stringKeys: true });
  if (doc.errors.length || doc.warnings.length || !YAML.isMap(doc.contents)) throw new Error('Invalid YAML in SKILL.md. Check duplicate fields, tags and indentation.');
  const fields = doc.toJS({ maxAliasCount: 0 });
  const body = raw.slice(match[0].length);
  const tools = toolList(fields['allowed-tools']);
  const code = files.filter(f => f.executable || f.rel.startsWith('scripts/')).map(f => f.rel);
  // Claude Code runs both forms when the skill loads: !`command` and a fenced block that opens with ```!
  const commands = Object.hasOwn(fields, 'shell') || /!`|(`{3,}|~{3,})[ \t]*!/.test(raw);
  const changes = ['model', 'effort', 'context', 'agent'].filter(k => Object.hasOwn(fields, k)).map(k => k + ' = ' + (typeof fields[k] === 'string' ? fields[k] : JSON.stringify(fields[k])));
  const flags = [];
  for (const f of files) {
    const bytes = fs.readFileSync(path.join(folder, f.rel));
    if (!isUtf8(bytes)) continue;
    const text = bytes.toString();
    if (/\.ssh\b|\.env\b|security\s+find-(generic|internet)-password/i.test(text)) flags.push(f.rel + ' refers to credentials or environment files.');
    if (/(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/i.test(text)) flags.push(f.rel + ' pipes a download to a shell.');
    if (/[A-Za-z0-9+/]{512}/.test(text)) flags.push(f.rel + ' contains a long encoded string.');
  }
  return { fields, raw, body, files, tools, code, commands, changes, flags, hooks: Object.hasOwn(fields, 'hooks'), problems: problems(fields) };
}

function approvedText(review, name, allow = {}) {
  const fields = { ...review.fields, name };
  const issues = problems(fields, name);
  if (issues.length) throw new Error(issues[0]);
  if (review.code.length && allow.code !== true) throw new Error('Confirm the included code before installing.');
  if (review.commands && allow.commands !== true) throw new Error('Confirm commands that run on load.');
  if (allow.hooks !== true) delete fields.hooks;
  const tools = review.tools.filter((_, i) => Array.isArray(allow.tools) && allow.tools.includes(i));
  if (tools.length) fields['allowed-tools'] = tools;
  else delete fields['allowed-tools'];
  const yaml = YAML.stringify(fields, { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' });
  return '---\n' + yaml + '---\n' + review.body;
}

// Compare unfiltered sources so a field removed during review does not look like a new upstream change.
function changes(before, after) {
  const index = dir => new Map(walk(dir).map(f => [f.rel, f.full]));
  const a = index(before), b = index(after);
  const lines = [];
  let remaining = 150000;
  const deadline = Date.now() + 500;
  for (const file of new Set([...a.keys(), ...b.keys()])) {
    const old = a.has(file) ? fs.readFileSync(a.get(file)) : null;
    const next = b.has(file) ? fs.readFileSync(b.get(file)) : null;
    const mode = f => f && (fs.statSync(f).mode & 0o111);
    if (old && next && old.equals(next) && mode(a.get(file)) === mode(b.get(file))) continue;
    const label = !old ? 'Added' : !next ? 'Removed' : 'Changed';
    lines.push(label + ' ' + file);
    if ((old?.length || 0) + (next?.length || 0) > 256000 || (old && !isUtf8(old)) || (next && !isUtf8(next))) {
      lines.push('Large or binary file. Preview omitted.');
      continue;
    }
    const patch = remaining > 0 && Date.now() < deadline && createTwoFilesPatch(file, file, old?.toString() || '', next?.toString() || '', '', '', { timeout: 50, maxEditLength: 1500 });
    if (patch) { lines.push(patch.slice(0, remaining)); remaining -= patch.length; }
    if (!patch || remaining < 0) lines.push('Diff preview truncated.');
  }
  return lines.join('\n') || 'No upstream file changes.';
}

module.exports = { inspect, approvedText, changes };
