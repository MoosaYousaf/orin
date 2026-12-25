const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const { randomUUID } = require('node:crypto');
const { treeHash } = require('./skill-library');
const { inspect, approvedText, changes } = require('./skill-review');
const { materialize, marketplace, resolveCommit } = require('./skill-sources');
const { NAME } = require('./skills');

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
const remove = dir => fs.rmSync(dir, { recursive: true, force: true });
const CHECK_EVERY = 30 * 60 * 1000;
const version = r => ({ source: r.source, hash: r.hash, upstreamHash: r.upstreamHash });

class SkillInstaller {
  constructor(library, options = {}) {
    this.library = library;
    this.options = options;
    this.stages = new Map();
  }
  discard(id) {
    const item = this.stages.get(id);
    if (item) { clearTimeout(item.expiry); this.stages.delete(id); remove(item.dir); }
  }
  async stage(source, update = null, draftText = null) {
    if (this.stages.size >= 8) throw new Error('Close an open skill review first.');
    if (source.kind === 'folder') {
      const src = fs.realpathSync(source.path);
      const dest = this.library.dir;
      if (src === dest || src === path.parse(src).root || dest.startsWith(src + path.sep) || src.startsWith(dest + path.sep)) throw new Error('Choose a folder outside Orchestaff’s skill storage.');
    }
    const stageId = randomUUID();
    const dir = path.join(this.library.dir, 'staging', stageId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stage = { stageId, dir, update, source: { ...source } };
    this.stages.set(stageId, stage);
    stage.expiry = setTimeout(() => this.discard(stageId), 3600000);
    stage.expiry.unref();
    try {
      if (source.kind === 'marketplace') {
        stage.plugins = marketplace(source.path);
        return { stageId, choices: stage.plugins.map(p => p.label), title: 'Choose a plugin or skill' };
      }
      const root = path.join(dir, 'download');
      fs.mkdirSync(root);
      if (draftText !== null) {
        if (typeof draftText !== 'string' || Buffer.byteLength(draftText) > 5 * 1024 * 1024) throw new Error('SKILL.md must be text up to 5 MB.');
        if (source.kind === 'portable') {
          const original = this.library.record(source.original);
          if (source.originalId && source.originalId !== original.id) throw new Error('The original skill changed. Open a new portable draft.');
          stage.source.originalId = original.id;
          const originalFolder = this.library.folder(source.original);
          treeHash(originalFolder);
          fs.cpSync(originalFolder, root, { recursive: true, verbatimSymlinks: true });
        }
        fs.writeFileSync(path.join(root, 'SKILL.md'), draftText);
        stage.folders = ['.'];
      } else stage.folders = await materialize(stage.source, root, this.options);
      if (update && source.kind === 'zip' && source.folder) {
        if (!stage.folders.includes(source.folder)) throw new Error('The original skill folder is missing from this archive.');
        return this.review(stage, stage.folders.indexOf(source.folder));
      }
      if (stage.source.catalogId && (stage.folders.length !== 1 || stage.folders[0] !== '.')) {
        throw new Error('A catalog listing must point directly to one skill folder.');
      }
      if (!stage.folders.length) throw new Error('No SKILL.md found in the selected source.');
      if (stage.folders.length > 1) return { stageId, choices: stage.folders, title: 'Choose a skill folder' };
      return this.review(stage, 0);
    } catch (error) { this.discard(stageId); throw error; }
  }
  async choose(id, index) {
    const stage = this.stages.get(id);
    if (!stage || !Number.isInteger(index) || index < 0) throw new Error('Review expired.');
    if (stage.plugins) {
      const source = stage.plugins[index]?.source;
      if (!source) throw new Error('Unknown plugin.');
      const selected = await this.stage({ ...source, market: true });
      this.discard(id);
      return selected;
    }
    return this.review(stage, index);
  }
  review(stage, index) {
    const { stageId, dir, source, update } = stage;
    const rel = stage.folders[index];
    if (!rel || stage.review) throw new Error('Choose a skill from this review.');
    const folder = path.join(dir, 'download', rel);
    if (stage.folders.some(x => x !== rel && (rel === '.' || x.startsWith(rel + '/')))) throw new Error('Choose one nested skill without other skills inside it.');
    const review = inspect(folder);
    if (source.catalogName && review.fields.name !== source.catalogName) throw new Error('The downloaded skill name differs from the catalog listing.');
    if (source.market && review.files.some(f => /^(?:\.claude-plugin|\.codex-plugin|hooks|agents|\.mcp\.json|plugin\.json)(?:\/|$)/i.test(f.rel))) {
      throw new Error('Select a standalone skill folder without plugin hooks, agents or MCP servers.');
    }
    if (source.kind === 'zip') source.folder = rel;
    if (source.kind === 'folder' && rel !== '.') source.path = path.join(source.path, rel);
    if (source.kind === 'github' && rel !== '.') source.subdir = [source.subdir, rel].filter(Boolean).join('/');
    const original = source.kind === 'github' ? source.subdir : rel === '.' && source.kind === 'folder' ? source.path : rel;
    const name = update || (typeof review.fields.name === 'string' ? review.fields.name : '');
    const folderName = original && original !== '.' ? path.basename(original) : '';
    const record = update && this.library.record(update);
    const active = update && this.library.folder(update);
    const upstream = update && path.join(this.library.dir, 'upstream', update);
    const baseline = record?.upstreamHash ? upstream : active;
    if (record?.upstreamHash && treeHash(upstream) !== record.upstreamHash) throw new Error('The saved upstream snapshot changed.');
    const diff = record ? changes(baseline, folder) : null;
    const activeHash = record && treeHash(active);
    const localDiff = record && activeHash !== record.hash ? changes(active, folder) : null;
    Object.assign(stage, { folder, review, hash: treeHash(folder), activeHash, installationId: record?.id, prior: record && JSON.stringify(version(record)) });
    const { fields, ...details } = review;
    return { stageId, ...details, source, name, folderName, update, diff, localDiff, previousCommit: record?.source.commit, priorScope: record?.scope };
  }
  previewFile(id, index) {
    const stage = this.stages.get(id);
    const entry = Number.isInteger(index) && stage?.review?.files[index];
    if (!entry || treeHash(stage.folder) !== stage.hash) throw new Error('Staged file missing or changed.');
    const bytes = fs.readFileSync(path.join(stage.folder, entry.rel));
    if (!isUtf8(bytes) || bytes.includes(0)) return 'Binary file. Text preview unavailable.';
    const limit = 256 * 1024;
    return bytes.subarray(0, limit).toString() + (bytes.length > limit ? '\nPreview limited to 256 KB.' : '');
  }
  async update(name) {
    const record = this.library.record(name);
    if (!['folder', 'zip', 'github'].includes(record.source.kind)) throw new Error('Choose a new source to update this skill.');
    return this.stage(record.source, name);
  }
  async check(name, force = false) {
    const record = this.library.record(name);
    if (record.source.kind !== 'github' || record.source.catalogId) return;
    if (!force && Date.now() - (record.checkedAt || 0) < CHECK_EVERY) return record.available;
    const source = record.source;
    const sha = await resolveCommit(source, this.options);
    if (this.library.data.skills[name]?.source !== source) return;
    record.checkedAt = Date.now();
    record.available = source.commit !== sha ? sha : null;
    this.library.write();
    return record.available;
  }
  // Every 30 minutes per GitHub skill (the main process runs it on a timer and when the window gets focus).
  // True when a skill got or lost an available update, so the Skills views reload only on a change.
  async checkAll() {
    let changed = false;
    for (const { name } of this.library.list()) {
      const before = this.library.data.skills[name]?.available ?? null;
      try { await this.check(name); } catch { /* Offline. Manual checks report the error. */ }
      if ((this.library.data.skills[name]?.available ?? null) !== before) changed = true;
    }
    return changed;
  }
  install(id, workspaceId, { name, allow, all, installOnly, models, activation } = {}) {
    const stage = this.stages.get(id);
    if (!stage?.review) throw new Error('Review this skill first.');
    if (typeof name !== 'string' || !NAME.test(name)) throw new Error('Choose a valid skill name.');
    const { folder, review, source, update, hash, dir } = stage;
    if (treeHash(folder) !== hash || JSON.stringify(inspect(folder).files) !== JSON.stringify(review.files)) throw new Error('The staged files changed. Review again.');
    if (!update && source.catalogId) {
      const installed = Object.values(this.library.data.skills).some(({ source: prior }) =>
        prior?.catalogId === source.catalogId || (source.catalogKey && prior?.catalogKey === source.catalogKey));
      if (installed) throw new Error('This catalog skill is already installed.');
    }
    if (update && update !== name) throw new Error('An update must keep the installed name.');
    if (!update && this.library.data.skills[name]) throw new Error('This name is taken. Rename the skill or update it from its menu.');
    const text = approvedText(review, name, allow);
    const next = path.join(dir, 'approved');
    remove(next);
    copy(folder, next);
    fs.writeFileSync(path.join(next, 'SKILL.md'), text);
    const info = { source, hash: treeHash(next), upstreamHash: hash };
    if (update) {
      const record = this.library.record(name);
      if (stage.installationId !== record.id || stage.prior !== JSON.stringify(version(record)) || treeHash(this.library.folder(name)) !== stage.activeHash) throw new Error('The installed version changed. Review again.');
      this.replace(record, next, folder, info);
    } else {
      const upstream = path.join(this.library.dir, 'upstream', name);
      if (fs.existsSync(upstream)) throw new Error('An upstream snapshot already exists under this name.');
      fs.mkdirSync(path.dirname(upstream), { recursive: true });
      try {
        copy(folder, upstream);
        this.library.install(name, staging => fs.cpSync(next, staging, { recursive: true, verbatimSymlinks: true }), source, installOnly ? null : workspaceId, [], { upstreamHash: hash, all: !installOnly && all === true, models, activation,
          portableFrom: source.kind === 'portable' ? source.originalId : null });
      } catch (error) { remove(upstream); throw error; }
    }
    this.discard(id);
    return name;
  }
  rollback(name) {
    const record = this.library.record(name);
    const prev = path.join(this.library.dir, 'previous', name);
    if (!record.previous || treeHash(path.join(prev, 'installed')) !== record.previous.hash) throw new Error('No intact previous version.');
    if (treeHash(this.library.folder(name)) !== record.hash) throw new Error('Save your local edits before rolling back.');
    const upstream = record.previous.upstreamHash && path.join(prev, 'upstream');
    if (upstream && treeHash(upstream) !== record.previous.upstreamHash) throw new Error('The previous snapshot changed.');
    this.replace(record, path.join(prev, 'installed'), upstream, record.previous, true);
  }
  // Prepare every destination beside its original so each rename stays on the same volume.
  // Retain the originals until both the file swaps and the atomic record write succeed.
  replace(record, next, raw, info, rollback = false) {
    const { name } = record, lib = this.library;
    const live = lib.folder(name), upstream = path.join(lib.dir, 'upstream', name), previous = path.join(lib.dir, 'previous', name);
    const old = structuredClone(record), moves = [];
    const prepare = (target, fill) => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const temp = fs.mkdtempSync(path.join(path.dirname(target), '.orin-stage-'));
      const move = { target, temp, before: path.join(temp, 'old'), after: path.join(temp, 'new') };
      moves.push(move);
      if (fill) fill(move.after);
    };
    let committed = false;
    try {
      const prior = { ...version(record), hash: treeHash(live) };
      if (record.upstreamHash && treeHash(upstream) !== record.upstreamHash) throw new Error('The original source snapshot changed.');
      if (!record.upstreamHash && fs.existsSync(upstream)) throw new Error('Unexpected source snapshot. Update cancelled.');
      if (!record.previous && fs.existsSync(previous)) throw new Error('Unexpected previous version. Update cancelled.');
      prepare(live, dir => copy(next, dir));
      prepare(upstream, raw && (dir => copy(raw, dir)));
      prepare(previous, !rollback && (dir => {
        copy(live, path.join(dir, 'installed'));
        if (record.upstreamHash) copy(upstream, path.join(dir, 'upstream'));
      }));
      for (const placed of record.placed) {
        if (!lib.unchanged(record, placed)) throw new Error(`Personal copy changed or missing at ${placed.path}. Save it separately before replacing it.`);
        prepare(placed.path, dir => copy(next, dir));
      }
      for (const move of moves) {
        if (fs.existsSync(move.target)) { fs.renameSync(move.target, move.before); move.saved = true; }
        if (fs.existsSync(move.after)) { fs.renameSync(move.after, move.target); move.installed = true; }
      }
      Object.assign(record, info, { upstreamHash: info.upstreamHash, previous: rollback ? null : prior, updatedAt: lib.now(), checkedAt: 0, available: null });
      for (const placed of record.placed) placed.hash = info.hash;
      lib.write();
      committed = true;
    } catch (error) {
      lib.data.skills[name] = old;
      for (const move of moves.reverse()) {
        if (move.installed) fs.renameSync(move.target, move.after);
        if (move.saved) fs.renameSync(move.before, move.target);
      }
      throw error;
    } finally {
      for (const move of moves) if (committed || !fs.existsSync(move.before)) remove(move.temp);
    }
  }
}
module.exports = { SkillInstaller };
