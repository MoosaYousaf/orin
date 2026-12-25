const fs = require('node:fs/promises');
const path = require('node:path');

// Skills in the Agent Skills format (agentskills.io): a folder with a SKILL.md that starts with YAML frontmatter.
// Orchestaff reads the top-level scalar fields; nested maps and lists (metadata, hooks) only count as present.
const NAME = /^(?!-)(?!.*--)[a-z0-9-]{1,64}(?<!-)$/;

function frontmatter(text) {
  text = String(text ?? '');
  const match = text.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { fields: {}, body: text };
  const lines = match[1].split(/\r?\n/);
  const indented = line => line !== undefined && (/^[ \t]+\S/.test(line) || line.trim() === '');
  const fields = {};
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([A-Za-z][\w-]*):(?:[ \t]+(.*))?$/);
    if (!m) continue;
    let value = (m[2] || '').trim();
    const block = [];
    if (/^[>|][+-]?$/.test(value)) {
      // A block scalar: > folds its lines into one, | keeps them.
      while (indented(lines[i + 1])) block.push(lines[++i].trim());
      value = value[0] === '>' ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim();
    } else if (!value) {
      while (i + 1 < lines.length && /^[ \t]+\S|^-/.test(lines[i + 1])) block.push(lines[++i]);
      value = block.length ? { nested: block.join('\n') } : '';
    } else if (/^"[\s\S]*"$/.test(value)) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    } else if (/^'[\s\S]*'$/.test(value)) {
      value = value.slice(1, -1).replace(/''/g, "'");
    } else {
      // A plain value can go on over indented lines.
      while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1]) && !/^[ \t]+[\w-]+:/.test(lines[i + 1])) value += ' ' + lines[++i].trim();
    }
    fields[m[1]] = value;
  }
  return { fields, body: text.slice(match[0].length) };
}

const text = value => (typeof value === 'string' ? value : '');

// Spec problems that stop an install. folder: the folder name the skill will have.
function problems(fields, folder) {
  const out = [];
  const name = text(fields.name);
  if (!name) out.push('SKILL.md has no name.');
  else if (!NAME.test(name)) out.push(`The name "${name.slice(0, 80)}" must be 1 to 64 lowercase letters, digits, and single hyphens.`);
  else if (folder && name !== folder) out.push(`The name "${name}" must be the same as the folder name "${folder}".`);
  const description = text(fields.description).trim();
  if (!description) out.push('SKILL.md has no description.');
  else if (description.length > 1024) out.push('The description is longer than 1,024 characters.');
  if (text(fields.compatibility).length > 500) out.push('The compatibility text is longer than 500 characters.');
  return out;
}

// Reads one skill folder. Returns null when it has no SKILL.md.
async function readSkill(folder) {
  const raw = await fs.readFile(path.join(folder, 'SKILL.md'), 'utf8').catch(() => null);
  if (raw === null) return null;
  const { fields, body } = frontmatter(raw);
  return { fields, body, name: text(fields.name) || path.basename(folder), description: text(fields.description).trim() };
}

// Where the CLI agents look for skills, and which agents read each place (measured 2026-12-17, see ARCHITECTURE.md).
// Personal folders hold the user's own skills for every project; repository folders belong to the workspace.
const PERSONAL = [
  { source: 'Claude', folder: '.claude/skills', readers: ['claude'] },
  { source: 'Agents', folder: '.agents/skills', readers: ['codex', 'agy'] },
  { source: 'Codex', folder: '.codex/skills', readers: ['codex'] },
  { source: 'Antigravity', folder: '.gemini/config/skills', readers: ['agy'] }
];
const REPOSITORY = [
  { source: 'Workspace', folder: '.agents/skills', readers: ['codex', 'agy'] },
  { source: 'Workspace', folder: '.claude/skills', readers: ['claude'] }
];

async function scan(base, place, kind) {
  const folder = path.join(base, place.folder);
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  // Dot folders (such as .trash) are not skills. A link to a folder counts: Claude Code and Codex follow it.
  const found = await Promise.all(entries.filter(e => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())).map(async e => {
    const dir = path.join(folder, e.name);
    const skill = await readSkill(dir);
    return skill && { kind, source: place.source, readers: place.readers, name: e.name, description: skill.description, path: dir };
  }));
  return found.filter(Boolean);
}

// Skill folders on disk that Orchestaff does not manage: the personal folders of each CLI, then the workspace's own.
async function discover(cwd, home = process.env.HOME || '') {
  const lists = await Promise.all([
    ...PERSONAL.map(place => home ? scan(home, place, 'personal') : []),
    ...(cwd ? REPOSITORY.map(place => scan(cwd, place, 'repository')) : [])
  ]);
  return lists.flat();
}

// The / menu's view: every skill found on disk, repository skills first.
async function skills(cwd) {
  const found = await discover(cwd);
  return [...found.filter(s => s.kind === 'repository'), ...found.filter(s => s.kind === 'personal')];
}

module.exports = { skills, discover, readSkill, frontmatter, problems, NAME, PERSONAL, REPOSITORY };
