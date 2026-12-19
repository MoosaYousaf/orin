const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const { discover, readSkill } = require('./skills');
const { treeHash, walk } = require('./skill-library');

// Per-workspace CLI copies and API tools. The library never becomes a CLI search root.
const GENERATION_TTL = 24 * 60 * 60 * 1000;
const READ_MAX = 256 * 1024;
const DESCRIPTION_SHORT = 200;
const CLAUDE_DESCRIPTION_MAX = 1536; // Claude Code cuts a listing entry here
const unknownDescription = 250; // a plugin or built-in skill whose text Orin cannot see

const USE_DESCRIPTION = 'Load the full instructions of one skill from the skills list in the system prompt. Call it before you act on a task that matches the skill, then follow the instructions it returns.';
const READ_DESCRIPTION = 'Read one file inside a skill folder, for example a reference that the skill instructions name. Give the path relative to the skill folder.';

// Kilobytes for the file list.
const size = bytes => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

class SkillDelivery {
  // dir: <userData>/Skills; library: SkillLibrary; home: the folder whose personal skill folders count.
  constructor({ dir, library, home = () => process.env.HOME || '', pluginRoot = () => path.join(process.env.HOME || '', '.claude/plugins/cache') }) {
    Object.assign(this, { dir, library, home, pluginRoot });
  }

  async inventory(workspace) {
    const placed = new Map(this.library.list().flatMap(r => r.placed.map(copy => [copy.path, { record: r, copy }])));
    const found = await discover(workspace.path, this.home());
    return found.map(skill => {
      const owner = placed.get(skill.path);
      const active = owner ? this.library.isActive(owner.record, workspace.id) : this.library.enabled(skill, workspace);
      const changed = owner && !this.library.unchanged(owner.record, owner.copy);
      return { ...skill, active, managed: !!owner, changed };
    });
  }

  async commandOptions(workspace) {
    const found = await this.inventory(workspace);
    return { library: await this.commandList(workspace, found), found: found.filter(s => s.active && !s.managed) };
  }

  async cli(workspace, route, planner = false, usage) {
    if (!['claude', 'codex', 'agy'].includes(route)) return {};
    const native = (await this.inventory(workspace)).filter(s => s.readers.includes(route));
    const repo = new Set(native.filter(s => s.active && s.kind === 'repository').map(s => s.name));
    const list = planner ? [] : this.library.active(workspace.id, route).filter(s => !repo.has(s.name));
    const names = new Set(list.map(s => s.name));
    const disabledSkills = [];
    const delivered = new Set(repo);
    for (const skill of native) {
      const shadowed = skill.kind === 'personal' && (repo.has(skill.name) || (!skill.managed && names.has(skill.name)));
      if (!skill.active || (planner && skill.managed) || shadowed || (skill.changed && route !== 'agy')) {
        if (route === 'codex') disabledSkills.push(fs.realpathSync(path.join(skill.path, 'SKILL.md')));
        // Claude overrides are by name. A repository skill and a personal skill can share it.
        if (route === 'claude' && !native.some(s => s.active && s.name === skill.name && s.kind === 'repository')) disabledSkills.push(skill.name);
      } else {
        if (skill.managed) delivered.add(skill.name);
        usage?.native(route, skill, skill.path);
      }
    }
    // A Claude name override also hides a same-named --add-dir skill. A plugin gives it a distinct orin: name.
    const off = new Set(disabledSkills);
    const plugin = route === 'claude' ? list.filter(s => off.has(s.name)) : [];
    const dir = this.generation(workspace, route, list.filter(s => !delivered.has(s.name) && !plugin.includes(s)));
    const pluginDir = plugin.length ? this.generation(workspace, 'plugin', plugin) : null;
    if (usage) for (const s of list) {
      if (plugin.includes(s)) usage.native(route, { ...s, kind: 'library' }, s.path, 'orin:' + s.name);
      else if (!delivered.has(s.name)) {
        const folder = route === 'agy' ? path.join(dir, '.agents/skills', s.name) : path.join(dir, s.name);
        usage.native(route, { ...s, kind: 'library' }, folder);
      }
    }
    return { addDirs: dir ? [dir] : [], disabledSkills: [...off], pluginDir };
  }

  // Every skill that applies to a run in this workspace on this route. One skill per name: the repository's own wins over
  // the library, and the library over a personal folder. Personal and repository skills that the route reads by itself
  // are not repeated here (they are listed with native: true).
  async resolve(workspace, route) {
    const found = (await this.inventory(workspace)).filter(s => s.active && !s.managed);
    const library = this.library.active(workspace.id, route).map(r => ({ kind: 'library', name: r.name, description: r.description, path: r.path, usage: r.usage?.count || 0 }));
    const seen = new Set(), out = [];
    for (const skill of [...found.filter(s => s.kind === 'repository'), ...library, ...found.filter(s => s.kind === 'personal')]) {
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      out.push({ ...skill, native: !!skill.readers?.includes(route) });
    }
    return out;
  }

  // Claude Code: the --add-dir folder for this workspace's active library skills, or null when there are none.
  // The folder holds copies, not links: a model that may write there changes only the copy, and the next run checks the
  // copies against the library hashes and rebuilds a changed generation.
  claude(workspace) {
    return this.generation(workspace, 'claude', this.library.active(workspace.id, 'claude'));
  }

  generation(workspace, route, list) {
    const manifest = JSON.stringify({ name: 'orin', version: '1.0.0' });
    const layout = { plugin: 'plugin/orin/skills', claude: 'claude/orin/.claude/skills', codex: 'codex', agy: 'agy/orin/.agents/skills' }[route];
    list = list.map(s => ({ ...s, hash: treeHash(s.path) }));
    if (!list.length || !/^[\w-]+$/.test(workspace.id)) return null;
    const id = crypto.createHash('sha256').update(JSON.stringify([route, list.map(s => [s.name, s.hash]).sort()])).digest('hex').slice(0, 16);
    const base = path.join(this.dir, 'delivery', workspace.id);
    const generation = path.join(base, id);
    const skillsDir = path.join(generation, layout);
    const pluginIntact = () => {
      const root = path.join(generation, 'plugin/orin');
      try {
        return fs.readdirSync(root).sort().join(',') === '.claude-plugin,skills'
          && fs.readdirSync(path.join(root, '.claude-plugin')).join(',') === 'plugin.json'
          && fs.readFileSync(path.join(root, '.claude-plugin/plugin.json'), 'utf8') === manifest;
      } catch { return false; }
    };
    const intact = () => {
      for (let dir = skillsDir; dir !== base; dir = path.dirname(dir)) {
        if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
      }
      return (route !== 'plugin' || pluginIntact()) && list.every(s => { try { return fs.lstatSync(path.join(skillsDir, s.name)).isDirectory() && treeHash(path.join(skillsDir, s.name)) === s.hash; } catch { return false; } })
        && fs.readdirSync(skillsDir).length === list.length;
    };
    if (!fs.existsSync(generation) || !intact()) {
      const temp = `${generation}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
      const tempSkills = path.join(temp, layout);
      try {
        fs.mkdirSync(tempSkills, { recursive: true });
        if (route === 'plugin') {
          const metadata = path.join(temp, 'plugin/orin/.claude-plugin');
          fs.mkdirSync(metadata);
          fs.writeFileSync(path.join(metadata, 'plugin.json'), manifest);
        }
        for (const s of list) fs.cpSync(this.library.folder(s.name), path.join(tempSkills, s.name), { recursive: true });
        fs.rmSync(generation, { recursive: true, force: true });
        fs.renameSync(temp, generation);
      } finally { fs.rmSync(temp, { recursive: true, force: true }); }
    }
    // Older generations of this workspace go after a day; a Claude Code process that started with one may still read it.
    const now = Date.now();
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (entry.name === id) continue;
      const full = path.join(base, entry.name);
      try { if (now - fs.statSync(full).mtimeMs > GENERATION_TTL) fs.rmSync(full, { recursive: true, force: true }); } catch {}
    }
    fs.utimesSync(generation, new Date(), new Date());
    return route === 'codex' ? skillsDir : path.join(generation, route, 'orin');
  }

  // The name Claude Code gives a library skill: orin:<name> when a personal or project skill has the same name.
  async claudeNames(workspace, inventory) {
    const found = (inventory || await this.inventory(workspace)).filter(s => (!s.managed || s.changed) && !(s.kind === 'repository' && s.active));
    const taken = new Set(found.filter(s => s.readers.includes('claude')).map(s => s.name));
    return new Map(this.library.active(workspace.id, 'claude').map(s => [s.name, taken.has(s.name) ? `orin:${s.name}` : s.name]));
  }

  // Library skills for the / menu and its expansion. Claude Code loads them itself, under the name it uses.
  async commandList(workspace, found) {
    const names = await this.claudeNames(workspace, found);
    return this.library.active(workspace.id).map(s => ({ kind: 'skill', name: s.name, description: s.description, hint: '', source: 'Library', claude: names.has(s.name), claudeName: names.get(s.name) || s.name, path: s.path }));
  }

  // API and local models: the catalog for the system prompt and the two skill tools. window: the model's context in
  // tokens. The catalog takes at most 2% of it (about 4 characters a token), at least 2,000 characters, and 8,000 when the
  // window is unknown. Over the budget, descriptions get short, then the least-used skills drop.
  async api(workspace, { route = 'api', window = 0, usage } = {}) {
    const list = await this.resolve(workspace, route);
    if (!list.length) return null;
    const budget = window ? Math.max(2000, Math.round(window * 0.02 * 4)) : 8000;
    const entry = (s, short) => `<skill name="${s.name}">${(short && s.description.length > DESCRIPTION_SHORT ? `${s.description.slice(0, DESCRIPTION_SHORT - 1)}…` : s.description).replace(/</g, '&lt;')}</skill>`;
    const total = (items, short) => items.reduce((n, s) => n + entry(s, short).length + 1, 0);
    let kept = list, short = false;
    if (total(kept, false) > budget) short = true;
    const dropped = [];
    if (total(kept, true) > budget) {
      // Least used first out; among equals, the later ones (personal folders come last).
      const order = [...kept].map((s, i) => ({ s, i })).sort((a, b) => a.s.usage - b.s.usage || b.i - a.i);
      const out = new Set();
      while (order.length && total(kept.filter(s => !out.has(s)), true) > budget) out.add(order.shift().s);
      kept = kept.filter(s => !out.has(s));
      dropped.push(...[...out].map(s => s.name));
    }
    const catalog = `Skills are folders of instructions for special tasks. When a task matches a skill, call orin__use_skill with its name first. Then follow its instructions.\n<skills>\n${kept.map(s => entry(s, short)).join('\n')}\n</skills>`;
    const byName = new Map(list.map(s => [s.name, s]));
    return { catalog, dropped, skills: list, tools: [this.useTool(byName, usage, workspace), this.readTool(byName)] };
  }

  useTool(byName, usage, workspace) {
    return {
      qualified: 'orin__use_skill', server: 'Orin', name: 'use_skill', description: USE_DESCRIPTION,
      inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string', description: 'The skill name from the skills list.' } } },
      call: async input => {
        const skill = byName.get(String(input?.name || ''));
        if (!skill) return { output: `No skill named ${String(input?.name || '').slice(0, 80)} is in the skills list.`, isError: true };
        const read = await readSkill(skill.path);
        if (!read) return { output: `The skill ${skill.name} has no SKILL.md any more.`, isError: true };
        let files = [];
        try { files = walk(skill.path).filter(f => f.rel !== 'SKILL.md'); } catch {}
        if (usage) usage.note(skill);
        else if (skill.kind === 'library') this.library.recordUses(workspace.id, [{ name: skill.name }]);
        const list = files.slice(0, 200).map(f => `${f.rel} (${size(f.size)})`).join('\n');
        const scripts = files.some(f => f.rel.startsWith('scripts/'));
        return { output: `<skill name="${skill.name}">\n${read.body.trim()}\n</skill>${files.length ? `\n\nFiles in this skill (read one with orin__read_skill_file):\n${list}${files.length > 200 ? `\n… and ${files.length - 200} more` : ''}` : ''}${scripts ? '\n\nScripts cannot run here. Read a script and follow its steps, or tell the user the command to run.' : ''}` };
      }
    };
  }

  readTool(byName) {
    return {
      qualified: 'orin__read_skill_file', server: 'Orin', name: 'read_skill_file', description: READ_DESCRIPTION,
      inputSchema: { type: 'object', required: ['name', 'path'], properties: { name: { type: 'string' }, path: { type: 'string', description: 'For example references/guide.md' } } },
      call: async input => {
        const skill = byName.get(String(input?.name || ''));
        if (!skill) return { output: `No skill named ${String(input?.name || '').slice(0, 80)} is in the skills list.`, isError: true };
        const outside = { output: 'That path is outside the skill folder.', isError: true };
        let root, full;
        try { root = fs.realpathSync(skill.path); full = fs.realpathSync(path.resolve(root, String(input?.path || ''))); }
        catch { return { output: `${String(input?.path || '').slice(0, 200)} does not exist in the skill ${skill.name}.`, isError: true }; }
        if (!full.startsWith(root + path.sep)) return outside;
        const stat = fs.statSync(full);
        if (!stat.isFile()) return { output: 'That path is a folder. Give a file path.', isError: true };
        if (stat.size > READ_MAX) return { output: 'The file is larger than 256 KB.', isError: true };
        const bytes = fs.readFileSync(full);
        if (bytes.includes(0) || !isUtf8(bytes)) return { output: 'The file is not text.', isError: true };
        return { output: bytes.toString('utf8') };
      }
    };
  }

  // The Claude Code budget meter: the skills that Claude Code listed in its last run in this workspace (system/init),
  // the characters their names and descriptions take, and the listing budget (1% of the context, about 4 characters a
  // token). Plugin skills are read from Claude Code's plugin folder; a skill Orin cannot read counts as 250 characters.
  async meter(workspace, contextWindow) {
    const loaded = this.library.loaded(workspace.id, 'claude');
    if (!loaded) return null;
    const known = new Map();
    for (const s of await this.resolve(workspace, 'claude')) known.set(s.name, s.description);
    for (const [name, claudeName] of await this.claudeNames(workspace)) known.set(claudeName, known.get(name) ?? '');
    const plugin = this.pluginDescriptions();
    let chars = 0, estimated = 0;
    for (const name of loaded.names) {
      const description = known.has(name) ? known.get(name) : plugin.get(name);
      if (description === undefined) estimated++;
      chars += name.length + 4 + Math.min(CLAUDE_DESCRIPTION_MAX, description === undefined ? unknownDescription : description.length);
    }
    const window = contextWindow(loaded.model) || 200000;
    return { cli: 'claude', count: loaded.names.length, chars, budget: Math.round(window * 0.01 * 4), window, estimated, at: loaded.at };
  }

  // name -> description of plugin skills in Claude Code's plugin cache (<cache>/<market>/<plugin>/<version>/skills/<skill>).
  pluginDescriptions() {
    const out = new Map();
    const read = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')); } catch { return []; } };
    for (const market of read(this.pluginRoot())) {
      for (const plugin of read(path.join(this.pluginRoot(), market.name))) {
        for (const version of read(path.join(this.pluginRoot(), market.name, plugin.name))) {
          const skillsDir = path.join(this.pluginRoot(), market.name, plugin.name, version.name, 'skills');
          for (const skill of read(skillsDir)) {
            try {
              const text = fs.readFileSync(path.join(skillsDir, skill.name, 'SKILL.md'), 'utf8');
              const match = text.match(/^description:\s*(.+)$/m);
              out.set(`${plugin.name}:${skill.name}`, (match?.[1] || '').replace(/^["']|["']$/g, ''));
            } catch {}
          }
        }
      }
    }
    return out;
  }
}

module.exports = { SkillDelivery };
