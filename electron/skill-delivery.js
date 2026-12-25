const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const commands = require('./commands');
const { discover, readSkill } = require('./skills');
const { availability } = require('./skill-policy');
const { catalogPlan } = require('./skill-insights');
const { treeHash, walk } = require('./skill-library');

// Per-workspace CLI copies and API tools. The library never becomes a CLI search root.
const GENERATION_TTL = 24 * 60 * 60 * 1000;
const READ_MAX = 256 * 1024;
const CLAUDE_DESCRIPTION_MAX = 1536; // Claude Code cuts a listing entry here
const unknownDescription = 250; // a plugin or built-in skill whose text Orchestaff cannot see

const USE_DESCRIPTION = 'Load the full instructions of one skill from the skills list in the system prompt. Call it before you act on a task that matches the skill, then follow the instructions it returns.';
const READ_DESCRIPTION = 'Read one file inside a skill folder, for example a reference that the skill instructions name. Give the path relative to the skill folder.';

// Kilobytes for the file list.
const size = bytes => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

class SkillDelivery {
  // dir: <userData>/Skills; library: SkillLibrary; home: the folder whose personal skill folders count.
  constructor({ dir, library, home = () => process.env.HOME || '', pluginRoot = () => path.join(process.env.HOME || '', '.claude/plugins/cache') }) {
    Object.assign(this, { dir, library, home, pluginRoot });
  }

  async inventory(workspace, target) {
    const placed = new Map(this.library.list().flatMap(r => r.placed.map(copy => [copy.path, { record: r, copy }])));
    const eligible = target?.route && new Set(this.library.active(workspace.id, target.route, target).map(skill => skill.id));
    const found = await discover(workspace.path, this.home());
    return found.map(skill => {
      const owner = placed.get(skill.path);
      const active = owner ? eligible ? eligible.has(owner.record.id) : this.library.isActive(owner.record, workspace.id) : this.library.enabled(skill, workspace);
      const changed = owner && !this.library.unchanged(owner.record, owner.copy);
      return { ...skill, active, managed: !!owner, owner: owner?.record.id, changed };
    });
  }

  sourceKey(workspace, skill) {
    return skill.kind === 'library' ? 'library:' + skill.id : this.library.externalKey(skill, workspace);
  }

  chooseSources(workspace, external, library) {
    const choices = new Map();
    for (const skill of [...external.filter(s => s.kind === 'repository'), ...library, ...external.filter(s => s.kind === 'personal')]) {
      const preferred = this.library.sourceChoice(workspace.id, skill.name);
      if (!choices.has(skill.name) || preferred === this.sourceKey(workspace, skill)) choices.set(skill.name, skill);
    }
    return choices;
  }

  async commandOptions(workspace, target, inventory) {
    inventory ||= await this.inventory(workspace);
    const external = inventory.filter(s => s.active && !s.managed);
    const active = this.library.active(workspace.id, target?.route, target, true).map(s => ({ ...s, kind: 'library' }));
    const winners = this.chooseSources(workspace, external, active);
    const found = external.filter(s => winners.get(s.name) === s).map(s => {
      // Claude resolves native copies by name. If the user makes an explicit
      // choice, expand the selected external copy by path in the app.
      const chosen = this.library.sourceChoice(workspace.id, s.name);
      return chosen ? { ...s, explicitSource: true } : s;
    });
    const library = (await this.commandList(workspace, inventory, target)).filter(s => winners.get(s.name)?.path === s.path);
    return { library, found };
  }

  async collisions(workspace, inventory) {
    const external = (inventory || await this.inventory(workspace)).filter(s => !s.managed);
    const records = this.library.list().map(s => ({ ...s, kind: 'library', active: this.library.isActive(s, workspace.id), source: 'My Skills' }));
    const pairs = new Map();
    for (const skill of [...records, ...external]) {
      if (!pairs.has(skill.name)) pairs.set(skill.name, []);
      pairs.get(skill.name).push(skill);
    }
    for (const name of Object.keys(this.library.data.sourceChoices?.[workspace.id] || {})) {
      if (!pairs.has(name)) pairs.set(name, []);
    }
    return [...pairs].filter(([name, copies]) => copies.length > 1 || this.library.sourceChoice(workspace.id, name)).map(([name, copies]) => {
      const preferred = this.library.sourceChoice(workspace.id, name);
      return {
        name, preferred,
        copies: copies.map(skill => ({ key: this.sourceKey(workspace, skill), path: skill.path, source: skill.source,
          active: skill.active, readers: skill.readers || [] }))
      };
    });
  }

  async selectable(workspace, target, inventory) {
    const options = await this.commandOptions(workspace, target, inventory);
    return (await commands.list(workspace.path, options)).filter(item => item.kind === 'skill');
  }

  async selected(workspace, target, refs) {
    if (!refs.length) return [];
    const choices = await this.selectable(workspace, target);
    return Promise.all(refs.map(async ref => {
      const skill = choices.find(item => item.skillKey === ref);
      if (!skill) throw new Error('A selected skill is unavailable for this workspace or model. Remove it or switch models.');
      const read = await readSkill(skill.path);
      if (!read?.body.trim()) throw new Error('Could not read the selected skill ' + skill.name + '.');
      if (Buffer.byteLength(read.body) > 64 * 1024) throw new Error('The selected skill is too large to attach. Use its native integration instead.');
      return { ...skill, body: read.body.trim(), kind: skill.origin };
    }));
  }

  planCLI(workspace, route, planner, target, inventory) {
    const native = inventory.filter(s => s.readers.includes(route));
    const active = native.filter(s => s.active && !s.managed);
    const library = planner ? [] : this.library.active(workspace.id, route, target, true).map(s => ({ ...s, kind: 'library' }));
    const winners = this.chooseSources(workspace, active, library);
    // Antigravity loads disk skills independently. Avoid adding an extra
    // copy when an external skill with that name will already be loaded.
    if (route === 'agy') for (const skill of native) {
      if (!skill.managed && winners.get(skill.name)?.kind === 'library') winners.set(skill.name, skill);
    }
    const list = library.filter(s => winners.get(s.name) === s && s.policy.activation === 'automatic');
    const blocked = new Set();
    const delivered = new Set();
    const used = [];
    for (const skill of native) {
      const winner = winners.get(skill.name);
      const isManagedWinner = winner?.kind === 'library' && skill.managed && skill.owner === winner.id && !skill.changed;
      const selected = skill.active && (winner === skill || isManagedWinner);
      if (selected) {
        if (isManagedWinner) delivered.add(skill.name);
        used.push(skill);
      } else if (route === 'codex') {
        const file = path.join(skill.path, 'SKILL.md');
        if (fs.existsSync(file)) blocked.add(fs.realpathSync(file));
      } else if (route === 'claude' && (!winner || winner.kind === 'library')) {
        // A name-only override cannot separate two external copies. An Orchestaff
        // copy gets a namespaced plugin when that name is turned off.
        blocked.add(skill.name);
      }
    }
    // If a named override is needed, CLI delivery uses the plugin even if a
    // managed personal copy also matches.
    if (route === 'claude') for (const name of blocked) delivered.delete(name);
    return { list, blocked, delivered, used };
  }

  async diagnostics(workspace, target, { window, automatic }) {
    const inventory = await this.inventory(workspace, target);
    const choices = await this.selectable(workspace, target, inventory);
    const manual = new Set(choices.map(skill => skill.path));
    const native = ['claude', 'codex', 'agy'].includes(target.route)
      ? this.planCLI(workspace, target.route, false, target, inventory) : null;
    const records = this.library.list();
    const selected = new Set(this.library.active(workspace.id, target.route, target, true).map(skill => skill.id));
    const api = ['api', 'local'].includes(target.route);
    const plan = api && automatic ? catalogPlan(await this.resolve(workspace, target.route, target, false, inventory), window) : null;
    const loaded = new Set(native?.list.map(skill => skill.id));
    const dropped = new Set(plan?.dropped);
    const compacted = new Set(plan?.compacted);
    const entries = records.map(record => {
      const gate = availability(record, workspace.id, target, true);
      let reason = gate;
      if (gate === 'available') {
        if (!selected.has(record.id)) reason = 'variant';
        else if (!manual.has(record.path)) reason = 'collision';
        else if (record.policy.activation === 'manual') reason = 'manual';
        else if (api && !automatic) reason = 'catalog-off';
        else if (dropped.has(record.name)) reason = 'budget';
        else if (compacted.has(record.name)) reason = 'shortened';
        else if (native && !loaded.has(record.id)) reason = 'native-collision';
        else if (!native && !api) reason = 'manual-route';
      }
      return {
        id: record.id, name: record.name, reason, selectable: manual.has(record.path),
        eligible: gate === 'available' && selected.has(record.id),
        activation: record.policy.activation,
        unused: this.library.unused(record, workspace.id),
        count: record.usage?.byWorkspace?.[workspace.id]?.count || 0,
        last: record.usage?.byWorkspace?.[workspace.id]?.last || null
      };
    });
    const collisions = await this.collisions(workspace, inventory);
    const chosen = new Map(choices.map(skill => [skill.name, skill.path]));
    for (const item of collisions) {
      item.chosen = chosen.get(item.name) || null;
      item.nativeLimit = target.route === 'agy' && item.copies.some(copy => copy.readers.includes('agy'))
        ? 'Antigravity can still load local copies independently.'
        : target.route === 'claude' && item.copies.filter(copy => copy.readers.includes('claude')).length > 1 &&
          item.copies.some(copy => copy.path === item.chosen && copy.readers.includes('claude'))
          ? 'Claude Code can keep other external copies with this name available. Orchestaff uses your chosen copy when you attach it.'
          : null;
    }
    return {
      entries, collisions, plan: plan && { ...plan, entries: plan.entries.length },
      discovery: api ? (automatic ? 'api' : 'off') : native ? target.route : 'manual'
    };
  }

  async cli(workspace, route, planner = false, usage, target = {}) {
    if (!['claude', 'codex', 'agy'].includes(route)) return {};
    const inventory = await this.inventory(workspace, { ...target, route });
    const { list, blocked, delivered, used } = this.planCLI(workspace, route, planner, target, inventory);
    for (const skill of used) {
      if (route !== 'claude' || !blocked.has(skill.name)) usage?.native(route, skill, skill.path);
    }
    // A Claude name override also hides a same-named --add-dir skill. A plugin gives it a distinct orin: name.
    const off = blocked;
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

  async resolve(workspace, route, target, manual = false, inventory) {
    const found = (inventory || await this.inventory(workspace)).filter(s => s.active && !s.managed).map(skill => ({
      ...skill, usage: this.library.data.external[this.library.externalKey(skill, workspace)]?.usage?.byWorkspace?.[workspace.id]?.count || 0
    }));
    const records = this.library.active(workspace.id, route, target, true).map(record => ({
      ...record, kind: 'library', usage: (record.usage?.byWorkspace ? record.usage.byWorkspace[workspace.id]?.count : record.usage?.count) || 0
    }));
    return [...this.chooseSources(workspace, found, records).values()]
      .filter(skill => manual || skill.policy?.activation !== 'manual')
      .map(skill => ({ ...skill, native: !!skill.readers?.includes(route) }));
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
  async claudeNames(workspace, inventory, target) {
    const model = { connectionId: 'claude-code', ...target };
    const detected = inventory || await this.inventory(workspace, { ...model, route: 'claude' });
    const { list, blocked } = this.planCLI(workspace, 'claude', false, model, detected);
    return new Map(list.map(skill => [skill.name, blocked.has(skill.name) ? `orin:${skill.name}` : skill.name]));
  }

  // Library skills for the / menu and its expansion. Claude Code loads them itself, under the name it uses.
  async commandList(workspace, found, target) {
    const names = await this.claudeNames(workspace, found, target);
    return this.library.active(workspace.id, target?.route, target, true).map(s => ({ kind: 'skill', origin: 'library', skillKey: s.variantGroup ? 'variant:' + s.variantGroup : 'library:' + s.id, skillLabel: s.variantTitle || s.name, name: s.name, description: s.description, hint: '', source: 'Library', claude: names.has(s.name), claudeName: names.get(s.name) || s.name, path: s.path }));
  }

  // API and local models: the catalog for the system prompt and the two skill tools. window: the model's context in
  // tokens. The catalog takes at most 2% of it (about 4 characters a token), at least 2,000 characters, and 8,000 when the
  // window is unknown. Over the budget, descriptions get short, then the least-used skills drop.
  async api(workspace, { route = 'api', window = 0, usage, target, requested, explicit = [], automatic = true } = {}) {
    const list = automatic ? await this.resolve(workspace, route, target) : [];
    for (const skill of explicit) {
      const collision = list.findIndex(item => item.name === skill.name);
      if (collision >= 0) list.splice(collision, 1);
      list.push(skill);
    }
    // Explicit invocation grants access to supporting files for this turn only.
    if (requested) {
      const selected = (await this.resolve(workspace, route, target, true)).find(s => s.path === requested);
      if (selected && !list.some(s => s.path === requested)) {
        const collision = list.findIndex(s => s.name === selected.name);
        if (collision >= 0) list.splice(collision, 1);
        list.push(selected);
      }
    }
    if (!list.length) return null;
    if (!automatic) return { tools: [this.readTool(new Map(list.map(skill => [skill.name, skill])))] };
    const plan = catalogPlan(list, window);
    const catalog = `Skills are folders of instructions for special tasks. When a task matches a skill, call orin__use_skill with its name first. Then follow its instructions.\n<skills>\n${plan.entries.join('\n')}\n</skills>`;
    const byName = new Map(list.map(s => [s.name, s]));
    return { catalog, dropped: plan.dropped, skills: list, tools: [this.useTool(byName, usage, workspace), this.readTool(byName)] };
  }

  useTool(byName, usage, workspace) {
    return {
      qualified: 'orin__use_skill', server: 'Orchestaff', name: 'use_skill', description: USE_DESCRIPTION,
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
      qualified: 'orin__read_skill_file', server: 'Orchestaff', name: 'read_skill_file', description: READ_DESCRIPTION,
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
  // token). Plugin skills are read from Claude Code's plugin folder; a skill Orchestaff cannot read counts as 250 characters.
  async meter(workspace, contextWindow) {
    const loaded = this.library.loaded(workspace.id, 'claude');
    if (!loaded) return null;
    const known = new Map();
    for (const s of await this.resolve(workspace, 'claude', { connectionId: 'claude-code', model: loaded.model })) known.set(s.name, s.description);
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
