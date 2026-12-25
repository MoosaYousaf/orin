const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { policy, assigned, availability } = require('./skill-policy');
const { portableVariant, removeMember, pickVariants } = require('./skill-groups');
const { writeJson } = require('./atomic');
const { frontmatter, problems, NAME, PERSONAL } = require('./skills');

// The skills library: one copy of each skill that Orchestaff manages, in <userData>/Skills/library/<name>/, and the records in
// orin-skills.json (source, tree hash, scope, usage). Design: docs/superpowers/specs/2026-12-17-skills-design.md.
const LIMITS = { files: 1000, bytes: 20 * 1024 * 1024, file: 5 * 1024 * 1024 };
const ROUTES = ['claude', 'codex', 'agy', 'api', 'local'];

// Every file of a skill folder, sorted. A link, a device, or a folder over the limits stops the walk: a skill is plain files.
function walk(root) {
  if (!fs.lstatSync(root).isDirectory()) throw new Error('A skill folder must be a real directory.');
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

const emptyData = () => ({ version: 2, skills: {}, loaded: {}, external: {}, share: false, collections: [], variants: [], sourceChoices: {} });
const cleanScope = scope => ({
  all: !!scope?.all,
  workspaces: [...new Set((Array.isArray(scope?.workspaces) ? scope.workspaces : []).map(String))],
  off: [...new Set((Array.isArray(scope?.off) ? scope.off : []).map(String))]
});

class SkillLibrary {
  // dir: <userData>/Skills; file: orin-skills.json; trash(path): moves a folder to the Trash (shell.trashItem in the app).
  constructor({ dir, file, trash, placementHome = null, now = () => new Date().toISOString() }) {
    Object.assign(this, { dir, file, trash, now, placementHome: placementHome ? path.resolve(placementHome) : null });
    this.root = path.join(dir, 'library');
    this.warning = null;
    try {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = { ...emptyData(), version: 1, ...loaded, skills: loaded.skills && typeof loaded.skills === 'object' ? loaded.skills : {}, loaded: loaded.loaded && typeof loaded.loaded === 'object' ? loaded.loaded : {} };
    } catch (error) {
      this.data = emptyData();
      if (error.code !== 'ENOENT') {
        const backup = `${file}.corrupt-${Date.now()}`;
        try { fs.renameSync(file, backup); } catch {}
        this.warning = `The skills list could not be read (${error.message}). A copy is at ${backup}.`;
      }
    }
    if (this.data.version === 1) {
      // Keep the original untouched if the atomic upgrade fails.
      fs.copyFileSync(file, file + '.v1-' + crypto.randomUUID() + '.bak', fs.constants.COPYFILE_EXCL);
      for (const record of Object.values(this.data.skills)) {
        record.id = crypto.randomUUID();
        record.policy = policy();
        record.scope = cleanScope(record.scope);
        record.placed ||= [];
      }
      this.data.version = 2;
      this.write();
    }
    if (this.data.version !== 2) throw new Error('Unsupported skills library version.');
    if (!Array.isArray(this.data.collections)) this.data.collections = [];
    if (!Array.isArray(this.data.variants)) this.data.variants = [];
    // A record whose folder is gone (deleted by hand) is dropped; a folder without a record stays on disk untouched.
    for (const name of Object.keys(this.data.skills)) if (!NAME.test(name) || !fs.existsSync(path.join(this.root, name, 'SKILL.md'))) delete this.data.skills[name];
    const installed = this.byId();
    for (const group of this.data.variants) for (const id of group.members) {
      if (!installed.has(id)) this.data.variants = removeMember(this.data.variants, id);
    }
  }
  write() { writeJson(this.file, this.data); }
  folder(name) {
    if (!NAME.test(String(name))) throw new Error('Unknown skill.');
    return path.join(this.root, name);
  }
  byId() { return new Map(Object.values(this.data.skills).map(record => [record.id, record])); }

  replaceGroups(key, groups) {
    const previous = this.data[key];
    this.data[key] = groups;
    try { this.write(); }
    catch (error) { this.data[key] = previous; throw error; }
  }

  record(name) {
    const record = Object.hasOwn(this.data.skills, name) && this.data.skills[name];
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
    if (real === this.dir || real.startsWith(this.dir + path.sep)) throw new Error('This folder is already in the Orchestaff skills folder.');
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
  install(name, fill, source, workspaceId, adopted = [], options = {}) {
    if (this.data.skills[name] || fs.existsSync(this.folder(name))) throw new Error(`The library already has a skill named ${name}. Remove it first, or rename the new one.`);
    const initial = policy({ models: options.models, activation: options.activation });
    const staging = path.join(this.dir, 'staging', crypto.randomUUID());
    fs.mkdirSync(staging, { recursive: true });
    try {
      fill(staging);
      const hash = treeHash(staging);
      fs.mkdirSync(this.root, { recursive: true });
      fs.renameSync(staging, this.folder(name));
      const at = this.now();
      this.data.skills[name] = { id: crypto.randomUUID(), policy: initial, name, source, hash, installedAt: at, updatedAt: at, scope: cleanScope({ workspaces: workspaceId ? [workspaceId] : [] }), routes: { off: [] }, placed: [], usage: { count: 0, last: null } };
      if (options.upstreamHash) this.data.skills[name].upstreamHash = options.upstreamHash;
      if (options.all) this.data.skills[name].scope = cleanScope({ all: true });
      const external = { ...this.data.external };
      const variants = this.data.variants;
      if (adopted.length) {
        const record = this.record(name);
        record.scope = cleanScope({ all: true, off: adopted.flatMap(folder => this.data.external['personal:' + folder]?.off || []) });
        record.placed = adopted.map(folder => ({ path: folder, hash, adopted: true }));
        for (const folder of adopted) delete this.data.external['personal:' + folder];
      }
      try {
        if (options.portableFrom) {
          const original = this.byId().get(options.portableFrom);
          if (!original) throw new Error('The original skill was removed. Review a new copy.');
          this.data.variants = portableVariant(variants, original, this.record(name), this.byId());
        }
        this.write();
      } catch (error) {
        delete this.data.skills[name];
        this.data.variants = variants;
        this.data.external = external;
        fs.renameSync(this.folder(name), staging);
        throw error;
      }
      return structuredClone(this.data.skills[name]);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  configured(name, patch) {
    const record = this.record(name);
    if (patch.id && patch.id !== record.id) throw new Error('Skill changed. Refresh the library.');
    const next = structuredClone(record);
    if (patch.scope) next.scope = cleanScope(patch.scope);
    next.policy = policy({ ...record.policy, ...patch, paused: record.policy.paused.filter(id => assigned(next.scope, id)) });
    if (patch.pause) {
      const { id, on } = patch.pause;
      if (!assigned(next.scope, id)) throw new Error('Assign this workspace first.');
      const paused = new Set(next.policy.paused);
      if (on) paused.add(id);
      else paused.delete(id);
      next.policy.paused = [...paused];
    }
    next.updatedAt = this.now();
    return next;
  }
  // Validate every installation before publishing one atomic settings change.
  configureMany(changes) {
    const previous = this.data.skills;
    const next = { ...previous };
    for (const { name, patch } of changes) {
      if (next[name] !== previous[name]) throw new Error('Duplicate skill selection.');
      next[name] = this.configured(name, patch);
    }
    this.data.skills = next;
    try { this.write(); }
    catch (error) { this.data.skills = previous; throw error; }
  }
  configure(name, patch) {
    this.configureMany([{ name, patch }]);
    return structuredClone(this.record(name));
  }
  bulk(items, action, workspaceId, value) {
    if (!Array.isArray(items) || !items.length) throw new Error('Select skills first.');
    this.configureMany(items.map(({ name, id }) => {
      const record = this.record(name);
      if (id !== record.id) throw new Error('Selection changed. Select the skills again.');
      const scope = structuredClone(record.scope);
      const patch = { id };
      switch (action) {
        case 'enable': case 'disable': patch.enabled = action === 'enable'; break;
        case 'global': patch.scope = { all: true }; break;
        case 'none': patch.scope = { all: false }; break;
        case 'assign': case 'unassign': {
          const field = scope.all ? 'off' : 'workspaces';
          const ids = new Set(scope[field]);
          if ((action === 'assign') !== scope.all) ids.add(workspaceId);
          else ids.delete(workspaceId);
          scope[field] = [...ids];
          patch.scope = scope;
          break;
        }
        case 'pause': case 'resume':
          if (assigned(scope, workspaceId)) patch.pause = { id: workspaceId, on: action === 'pause' };
          break;
        case 'models':
          if (value === undefined) throw new Error('Choose models first.');
          patch.models = value;
          break;
        case 'automatic': case 'manual': patch.activation = action; break;
        default: throw new Error('Unknown skill action.');
      }
      return { name, patch };
    }));
  }
  setScope(name, scope) { return this.configure(name, { scope }); }
  toggle(name, workspaceId, on) {
    const id = String(workspaceId), scope = structuredClone(this.record(name).scope);
    if (!assigned(scope, id)) {
      if (!on) return structuredClone(this.record(name));
      if (scope.all) scope.off = scope.off.filter(x => x !== id);
      else scope.workspaces.push(id);
    }
    return this.configure(name, { scope, pause: { id, on: !on } });
  }
  isActive(record, workspaceId, route, target = {}, manual = false) {
    return availability(record, workspaceId, route ? { ...target, route } : null, manual) === 'available';
  }
  active(workspaceId, route, target, manual) {
    const records = this.list();
    if (!route) return records.filter(record => this.isActive(record, workspaceId));
    const allowed = records.filter(record => this.isActive(record, workspaceId, route, target, true));
    const variants = pickVariants(allowed, this.data.variants, target || {});
    return manual ? variants : variants.filter(record => record.policy.activation === 'automatic');
  }
  sourceChoice(workspaceId, name) {
    const choices = this.data.sourceChoices?.[workspaceId];
    return choices && Object.hasOwn(choices, name) ? choices[name] : undefined;
  }
  setSourceChoice(workspaceId, name, key) {
    const previous = this.data.sourceChoices;
    const choices = { ...previous?.[workspaceId] };
    if (key) choices[name] = key;
    else delete choices[name];
    this.data.sourceChoices = { ...previous, [workspaceId]: choices };
    if (!Object.keys(choices).length) delete this.data.sourceChoices[workspaceId];
    try { this.write(); }
    catch (error) { this.data.sourceChoices = previous; throw error; }
  }
  externalKey(skill, workspace) {
    // Engineers use a different worktree for the same repository.
    const key = skill.kind === 'repository' ? path.relative(workspace.path, skill.path) : skill.path;
    return `${skill.kind}:${key}`;
  }
  enabled(skill, workspace) {
    return !this.data.external[this.externalKey(skill, workspace)]?.off.includes(workspace.id);
  }
  toggleExternal(skill, workspace, on) {
    const key = this.externalKey(skill, workspace);
    const off = new Set(this.data.external[key]?.off);
    if (on) off.delete(workspace.id);
    else off.add(workspace.id);
    if (off.size || this.data.external[key]?.usage) this.data.external[key] = { ...this.data.external[key], off: [...off] };
    else delete this.data.external[key];
    this.write();
  }
  async removeExternal(skill, workspace) {
    const managed = path.resolve(this.dir);
    const target = path.resolve(skill.path);
    if (target === managed || target.startsWith(managed + path.sep)) {
      throw new Error('Orchestaff manages this folder. Remove the skill from My Skills instead.');
    }
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) throw new Error('This skill folder is already gone.');
    await this.trash(target);
    if (skill.kind === 'personal') delete this.data.external[this.externalKey(skill, workspace)];
    this.write();
  }
  personalPaths(name) {
    if (!this.placementHome || !NAME.test(name)) throw new Error('Personal copies require the installed app and a valid skill name.');
    return PERSONAL.map(p => path.join(this.placementHome, p.folder, name));
  }
  checkPath(name, folder) {
    if (!this.personalPaths(name).includes(folder)) throw new Error('Unknown personal skill folder.');
    for (let dir = folder; dir !== this.placementHome; dir = path.dirname(dir)) {
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error(`Cannot manage a linked or non-directory path: ${dir}`);
    }
  }
  // Only identical folders transfer to Orchestaff. Show file-level differences before the user picks a version.
  preview(name, source) {
    this.checkPath(name, source);
    const hash = treeHash(source);
    const files = dir => new Map(walk(dir).map(f => [f.rel, crypto.createHash('sha256').update(fs.readFileSync(f.full)).digest('hex')]));
    const chosen = files(source), copies = [], differences = [];
    for (const folder of this.personalPaths(name)) {
      if (!fs.existsSync(path.join(folder, 'SKILL.md'))) continue;
      this.checkPath(name, folder);
      if (treeHash(folder) === hash) copies.push(folder);
      else {
        const other = files(folder);
        const changed = [...new Set([...chosen.keys(), ...other.keys()])].filter(f => chosen.get(f) !== other.get(f));
        differences.push({ folder, changed });
      }
    }
    if (!copies.includes(source)) throw new Error('This personal skill no longer exists.');
    return { hash, copies, differences };
  }
  adopt(name, source, reviewed) {
    const preview = this.preview(name, source);
    if (JSON.stringify(preview) !== JSON.stringify(reviewed)) throw new Error('The copies changed. Review them again.');
    const fields = frontmatter(fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8')).fields;
    const issues = problems({ ...fields, name: fields.name || name }, name);
    if (issues.length) throw new Error(issues[0]);
    // Keep the original bytes and permissions in place. Ownership transfers only after the library copy is verified.
    this.install(name, staging => {
      fs.cpSync(source, staging, { recursive: true, verbatimSymlinks: true });
      if (treeHash(staging) !== preview.hash) throw new Error('The personal skill changed during adoption.');
    }, { kind: 'adopted' }, null, preview.copies);
  }
  unchanged(record, copy) {
    try {
      this.checkPath(record.name, copy.path);
      return treeHash(copy.path) === copy.hash;
    } catch { return false; }
  }
  async unplace(record, includeAdopted) {
    for (const copy of [...record.placed]) {
      if (copy.adopted && !includeAdopted) continue;
      if (this.unchanged(record, copy)) await this.trash(copy.path);
      // A changed folder belongs to the user again.
      record.placed.splice(record.placed.indexOf(copy), 1);
      this.write();
    }
  }
  async syncCopies() {
    if (!this.placementHome) return [];
    const conflicts = [];
    const grouped = new Set(this.data.variants.flatMap(group => group.members));
    for (const record of Object.values(this.data.skills)) {
      // The terminal has no Orchestaff workspace or model picker to enforce exceptions.
      const global = record.scope.all && !record.scope.off.length && !record.policy.paused.length;
      const universal = record.policy.models === 'all' && !record.routes?.off?.length && !Array.isArray(record.source?.compatibility);
      if (!this.data.share || grouped.has(record.id) || !global || !universal || !record.policy.enabled || record.policy.activation !== 'automatic') { await this.unplace(record, false); continue; }
      const destinations = this.personalPaths(record.name).filter((_, i) => ['Claude', 'Agents'].includes(PERSONAL[i].source));
      for (const folder of destinations) {
        this.checkPath(record.name, folder);
        const existing = record.placed.find(c => c.path === folder);
        if (existing) {
          if (!this.unchanged(record, existing)) conflicts.push(folder);
          continue;
        }
        if (fs.existsSync(folder)) { conflicts.push(folder); continue; }
        const source = this.folder(record.name), hash = treeHash(source);
        fs.mkdirSync(path.dirname(folder), { recursive: true });
        fs.mkdirSync(folder);
        // Entry by entry: with errorOnExist, cpSync also refuses the folder that mkdirSync just claimed.
        for (const entry of fs.readdirSync(source)) {
          fs.cpSync(path.join(source, entry), path.join(folder, entry), { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
        }
        if (treeHash(folder) !== hash) throw new Error(`Copy changed during install: ${folder}`);
        record.placed.push({ path: folder, hash });
        this.write();
      }
    }
    return conflicts;
  }
  // Only descend through real directories in Orchestaff's generated layouts.
  async clearDelivery(name) {
    const base = path.join(this.dir, 'delivery');
    const dirs = parent => fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()
      ? fs.readdirSync(parent, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(parent, e.name)) : [];
    for (const workspace of dirs(base)) for (const generation of dirs(workspace)) {
      if (!/^[a-f0-9]{16}$/.test(path.basename(generation))) continue;
      for (const layout of ['claude/orin/.claude/skills', 'plugin/orin/skills', 'codex', 'agy/orin/.agents/skills']) {
        let folder = generation;
        for (const part of [...layout.split('/'), name]) {
          folder = path.join(folder, part);
          if (!fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) { folder = null; break; }
        }
        if (folder) await this.trash(folder);
      }
    }
  }
  async remove(name, { includeAdopted = false, id } = {}) {
    const record = this.record(name);
    if (id && record.id !== id) throw new Error('Skill changed. Refresh the library.');
    await this.unplace(record, includeAdopted);
    await this.clearDelivery(name);
    for (const kind of ['previous', 'upstream']) {
      if (!(kind === 'previous' ? record.previous : record.upstreamHash)) continue;
      const snapshot = path.join(this.dir, kind, name);
      if (fs.existsSync(snapshot)) await this.trash(snapshot);
    }
    const folder = this.folder(name);
    if (fs.existsSync(folder)) await this.trash(folder);
    delete this.data.skills[name];
    this.data.variants = removeMember(this.data.variants, record.id);
    this.data.collections = this.data.collections.map(collection => ({
      ...collection, members: collection.members.filter(member => member.skillId !== record.id)
    }));
    this.write();
  }
  recordUses(workspaceId, entries) {
    const last = this.now();
    for (const { name, key } of entries) {
      const record = key ? (this.data.external[key] ||= { off: [] }) : Object.hasOwn(this.data.skills, name) && this.data.skills[name];
      if (!record) continue;
      const usage = record.usage ||= { count: 0 };
      const byWorkspace = usage.byWorkspace ||= {};
      byWorkspace[workspaceId] = { count: (byWorkspace[workspaceId]?.count || 0) + 1, last };
      usage.count++;
      usage.last = last;
    }
    this.write();
  }
  catalogEnabled(connection) {
    return this.data.catalog?.[connection.id] ?? (connection.route !== 'local');
  }
  setCatalog(connection, enabled) {
    this.data.catalog = { ...this.data.catalog, [connection.id]: !!enabled };
    this.write();
  }
  unused(record, workspaceId) {
    const usage = record.usage;
    const last = usage?.byWorkspace?.[workspaceId]?.last || (!usage?.byWorkspace && usage?.last) || record.installedAt;
    return this.isActive(record, workspaceId) && Date.parse(last) <= Date.parse(this.now()) - 30 * 86400000;
  }
  prune(workspaceId, names) {
    const selected = Object.values(this.data.skills).filter(record => names.includes(record.name) && this.unused(record, workspaceId));
    if (selected.length) this.configureMany(selected.map(record => ({
      name: record.name, patch: { id: record.id, pause: { id: workspaceId, on: true } }
    })));
    return selected.map(record => record.name);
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
      if (record.usage?.byWorkspace) delete record.usage.byWorkspace[workspaceId];
      record.policy.paused = record.policy.paused.filter(x => x !== workspaceId);
      record.scope.workspaces = record.scope.workspaces.filter(x => x !== workspaceId);
      record.scope.off = record.scope.off.filter(x => x !== workspaceId);
    }
    for (const [key, value] of Object.entries(this.data.external)) {
      value.off = value.off.filter(id => id !== workspaceId);
      if (value.usage?.byWorkspace) delete value.usage.byWorkspace[workspaceId];
      if (!value.off.length && !Object.keys(value.usage?.byWorkspace || {}).length) delete this.data.external[key];
    }
    if (this.data.sourceChoices) delete this.data.sourceChoices[workspaceId];
    delete this.data.loaded[workspaceId];
    this.write();
  }
}

module.exports = { SkillLibrary, treeHash, walk, LIMITS, ROUTES };
