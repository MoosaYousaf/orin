const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJson } = require('./atomic');
const { frontmatter, problems, NAME } = require('./skills');

// The skills library: one copy of each skill that Orin manages, in <userData>/Skills/library/<name>/, and the records in
// orin-skills.json (source, tree hash, scope, usage). Design: docs/superpowers/specs/2026-12-17-skills-design.md.
const LIMITS = { files: 1000, bytes: 20 * 1024 * 1024, file: 5 * 1024 * 1024 };
const ROUTES = ['claude', 'codex', 'agy', 'api', 'local'];

// Every file of a skill folder, sorted. A link, a device, or a folder over the limits stops the walk: a skill is plain files.
function walk(root) {
  const files = [];
  let bytes = 0;
  const visit = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name), name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`${name} is a link. A skill can hold only plain files and folders.`);
      if (entry.isDirectory()) { visit(full, name); continue; }
      if (!entry.isFile()) throw new Error(`${name} is not a plain file.`);
      const { size } = fs.statSync(full);
      if (size > LIMITS.file) throw new Error(`${name} is larger than 5 MB.`);
      bytes += size;
      files.push({ rel: name, full, size });
      if (files.length > LIMITS.files) throw new Error('The skill has more than 1,000 files.');
      if (bytes > LIMITS.bytes) throw new Error('The skill is larger than 20 MB.');
    }
  };
  visit(root, '');
  return files;
}

// SHA-256 over each relative path and its bytes, in sorted order: equal folders have equal hashes.
function treeHash(root) {
  const hash = crypto.createHash('sha256');
  for (const file of walk(root)) hash.update(`${file.rel}\0${file.size}\0`).update(fs.readFileSync(file.full));
  return hash.digest('hex');
}

const emptyData = () => ({ version: 1, skills: {}, loaded: {} });
const cleanScope = scope => ({
  all: !!scope?.all,
  workspaces: [...new Set((Array.isArray(scope?.workspaces) ? scope.workspaces : []).map(String))],
  off: [...new Set((Array.isArray(scope?.off) ? scope.off : []).map(String))]
});

class SkillLibrary {
  // dir: <userData>/Skills; file: orin-skills.json; trash(path): moves a folder to the Trash (shell.trashItem in the app).
  constructor({ dir, file, trash, now = () => new Date().toISOString() }) {
    Object.assign(this, { dir, file, trash, now });
    this.root = path.join(dir, 'library');
    this.warning = null;
    try {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = { ...emptyData(), ...loaded, skills: loaded.skills && typeof loaded.skills === 'object' ? loaded.skills : {}, loaded: loaded.loaded && typeof loaded.loaded === 'object' ? loaded.loaded : {} };
    } catch (error) {
      this.data = emptyData();
      if (error.code !== 'ENOENT') {
        const backup = `${file}.corrupt-${Date.now()}`;
        try { fs.renameSync(file, backup); } catch {}
        this.warning = `The skills list could not be read (${error.message}). A copy is at ${backup}.`;
      }
    }
    // A record whose folder is gone (deleted by hand) is dropped; a folder without a record stays on disk untouched.
    for (const name of Object.keys(this.data.skills)) if (!NAME.test(name) || !fs.existsSync(path.join(this.root, name, 'SKILL.md'))) delete this.data.skills[name];
  }
  write() { writeJson(this.file, this.data); }
  folder(name) {
    if (!NAME.test(String(name))) throw new Error('Unknown skill.');
    return path.join(this.root, name);
  }
  record(name) {
    const record = this.data.skills[name];
    if (!record) throw new Error(`The library has no skill named ${name}.`);
    return record;
  }
  // The records with each skill's current description and folder.
  list() {
    return Object.values(this.data.skills).map(record => {
      let description = '';
      try { description = String(frontmatter(fs.readFileSync(path.join(this.folder(record.name), 'SKILL.md'), 'utf8')).fields.description || '').trim(); } catch {}
      return { ...structuredClone(record), description, path: this.folder(record.name) };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  // A new skill from a name and a description. It applies to the workspace it was made in (decision D2).
  create(name, description, workspaceId) {
    name = String(name || '').trim();
    description = String(description || '').trim().replace(/\s+/g, ' ');
    const issues = problems({ name, description });
    if (issues.length) throw new Error(issues[0]);
    const title = name.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
    const body = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${title}\n\nWrite the steps that the model follows when this skill applies.\n`;
    return this.install(name, staging => fs.writeFileSync(path.join(staging, 'SKILL.md'), body), { kind: 'created' }, workspaceId);
  }
  // A copy of a skill folder from disk. The folder takes the skill's name, as the spec asks.
  addFolder(source, workspaceId) {
    let real;
    try { real = fs.realpathSync(String(source)); } catch { throw new Error('The folder no longer exists.'); }
    if (!fs.statSync(real).isDirectory()) throw new Error('Choose a skill folder.');
    if (real === this.dir || real.startsWith(this.dir + path.sep)) throw new Error('This folder is already in the Orin skills folder.');
    let raw;
    try { raw = fs.readFileSync(path.join(real, 'SKILL.md'), 'utf8'); } catch { throw new Error('The folder has no SKILL.md. Choose the folder that holds it.'); }
    const { fields } = frontmatter(raw);
    const name = typeof fields.name === 'string' && fields.name ? fields.name : path.basename(real);
    const issues = problems({ ...fields, name });
    if (issues.length) throw new Error(issues[0]);
    walk(real);
    return this.install(name, staging => fs.cpSync(real, staging, { recursive: true, verbatimSymlinks: true }), { kind: 'folder', path: real }, workspaceId);
  }
  // Fills a staging folder, checks it, and moves it into the library in one rename.
  install(name, fill, source, workspaceId) {
    if (this.data.skills[name] || fs.existsSync(this.folder(name))) throw new Error(`The library already has a skill named ${name}. Remove it first, or rename the new one.`);
    const staging = path.join(this.dir, 'staging', crypto.randomUUID());
    fs.mkdirSync(staging, { recursive: true });
    try {
      fill(staging);
      const hash = treeHash(staging);
      fs.mkdirSync(this.root, { recursive: true });
      fs.renameSync(staging, this.folder(name));
      const at = this.now();
      this.data.skills[name] = { name, source, hash, installedAt: at, updatedAt: at, scope: cleanScope({ workspaces: workspaceId ? [workspaceId] : [] }), routes: { off: [] }, placed: [], usage: { count: 0, last: null } };
      this.write();
      return structuredClone(this.data.skills[name]);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  // scope: { all, workspaces, off }. all applies the skill to every workspace except those in off.
  setScope(name, scope) {
    const record = this.record(name);
    record.scope = cleanScope(scope);
    record.updatedAt = this.now();
    this.write();
    return structuredClone(record);
  }
  // Turns a skill on or off in one workspace and keeps its scope kind.
  toggle(name, workspaceId, on) {
    const record = this.record(name), id = String(workspaceId), scope = record.scope;
    if (scope.all) scope.off = on ? scope.off.filter(x => x !== id) : [...new Set([...scope.off, id])];
    else scope.workspaces = on ? [...new Set([...scope.workspaces, id])] : scope.workspaces.filter(x => x !== id);
    record.updatedAt = this.now();
    this.write();
    return structuredClone(record);
  }
  isActive(record, workspaceId, route) {
    if (route && record.routes?.off?.includes(route)) return false;
    return record.scope.all ? !record.scope.off.includes(workspaceId) : record.scope.workspaces.includes(workspaceId);
  }
  active(workspaceId, route) { return this.list().filter(record => this.isActive(record, workspaceId, route)); }
  // Moves the skill folder to the Trash and forgets the record. Only the library folder goes: it is Orin's own.
  async remove(name) {
    this.record(name);
    const folder = this.folder(name);
    if (fs.existsSync(folder)) await this.trash(folder);
    delete this.data.skills[name];
    this.write();
  }
  used(name) {
    const record = this.data.skills[name];
    if (!record) return;
    record.usage = { count: (record.usage?.count || 0) + 1, last: this.now() };
    this.write();
  }
  // The skill names that a CLI listed in its last run in a workspace (Claude Code's system/init), for the budget meter.
  noteLoaded(workspaceId, cli, names, model = '') {
    const list = (Array.isArray(names) ? names : []).map(String).slice(0, 2000);
    const before = this.data.loaded[workspaceId]?.[cli];
    if (before && before.model === model && JSON.stringify(before.names) === JSON.stringify(list)) return;
    this.data.loaded[workspaceId] = { ...this.data.loaded[workspaceId], [cli]: { names: list, model, at: this.now() } };
    this.write();
  }
  loaded(workspaceId, cli) { return this.data.loaded[workspaceId]?.[cli] || null; }
  // A removed workspace leaves every scope and every measurement.
  forgetWorkspace(workspaceId) {
    for (const record of Object.values(this.data.skills)) {
      record.scope.workspaces = record.scope.workspaces.filter(x => x !== workspaceId);
      record.scope.off = record.scope.off.filter(x => x !== workspaceId);
    }
    delete this.data.loaded[workspaceId];
    this.write();
  }
}

module.exports = { SkillLibrary, treeHash, walk, LIMITS, ROUTES };
